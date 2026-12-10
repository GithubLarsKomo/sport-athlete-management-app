import { pathToFileURL } from 'node:url';

const HOST = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const ACTIVITIES_PATH = '/activitylist-service/activities/search/activities?start=0&limit=1';
const MAX_BYTES = 1024 * 1024;
const TOKEN_BYTES = 16 * 1024;
class ProbeError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new ProbeError(code); };

async function boundedText(stream, limit, code) {
  if (!stream) fail(code);
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) fail(code);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function request(fetchImpl, path, method, authorization, accept, stage, maxBytes) {
  let response;
  try {
    response = await fetchImpl(HOST + path, {
      method, headers: { Authorization: authorization, Accept: accept },
      redirect: 'error', signal: AbortSignal.timeout(20000), cache: 'no-store'
    });
  } catch { fail(stage + '_TRANSPORT'); }
  if (response.status !== 200) {
    try { await response.body?.cancel(); } catch {}
    const status = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? response.status : 'UNKNOWN';
    fail(stage + '_HTTP_' + status);
  }
  try {
    return await boundedText(response.body, maxBytes, stage + '_BODY_LIMIT');
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    fail(stage + '_BODY_READ');
  }
}
function checkToken(raw) {
  const token = raw.trim();
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) fail('TOKEN_FORMAT');
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    if (!Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000) fail('TOKEN_EXPIRY');
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    fail('TOKEN_FORMAT');
  }
  return token;
}
export async function probe(key, { fetchImpl = globalThis.fetch } = {}) {
  try {
    if (typeof key !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(key)) fail('KEY_INVALID');
    const raw = await request(fetchImpl, TOKEN_PATH, 'POST', 'ApiKey ' + key, '*/*', 'TOKEN', TOKEN_BYTES);
    const token = checkToken(raw);
    const text = await request(fetchImpl, ACTIVITIES_PATH, 'GET', 'Bearer ' + token, 'application/json', 'ACTIVITY', MAX_BYTES);
    let list;
    try { list = JSON.parse(text); } catch { fail('ACTIVITY_JSON'); }
    if (!Array.isArray(list) || list.length > 1 || list.some(x => !x || typeof x !== 'object' ||
      !((typeof x.activityId === 'number' && Number.isSafeInteger(x.activityId) && x.activityId > 0) ||
        (typeof x.activityId === 'string' && /^[0-9]+$/.test(x.activityId))))) fail('ACTIVITY_SHAPE');
    return { status: list.length ? 'PASS' : 'HOLD', token: 'PASS', activity_read: 'PASS', sample_count: list.length,
      ...(list.length ? {} : { reason: 'EMPTY_ACTIVITY_LIST' }) };
  } catch (error) {
    return { status: 'FAIL', reason: error instanceof ProbeError ? error.code : 'UNEXPECTED' };
  }
}
async function main() {
  let result;
  try {
    if (process.argv.length !== 2 || process.stdin.isTTY) fail('KEY_STDIN_REQUIRED');
    // No arguments, env, token cache, DB, raw output, or API response on disk.
    const key = (await boundedText(process.stdin, 8192, 'KEY_INPUT_LIMIT')).trim();
    result = await probe(key);
  } catch (error) {
    result = { status: 'FAIL', reason: error instanceof ProbeError ? error.code : 'UNEXPECTED' };
  }
  console.log(JSON.stringify(result));
  console.log('GARMIN_G0C=' + result.status);
  process.exitCode = result.status === 'PASS' ? 0 : result.status === 'HOLD' ? 2 : 1;
}
// Standalone provider probes are retired: they have no DB interlock.
// Exported synthetic probe remains available to tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('GARMIN_G0C=RETIRED_USE_BOUND_IMPORT');process.exitCode=2;
}
