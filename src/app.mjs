import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveIdentity } from './auth.mjs';
import { readJson, sendJson, sendText } from './http.mjs';
import { commonEnvelope, validateAdaptationDecision, validateCheckin, validateCompletedSession } from './domain/contracts.mjs';
import { evaluateAdaptation } from './domain/skillz-adapter.mjs';
import { validatePlanPackage, validateSessionRevisionCommand } from './domain/planning.mjs';
import { normalizeCanonicalPlanImportBundle } from './domain/plan-import.mjs';
import { specialistIngestAuthorized } from './domain/p1-artifacts.mjs';
import { buildAthleteSnapshot } from './domain/athlete-snapshot.mjs';
import { produceSpecialistArtifacts } from './domain/specialist-producer.mjs';
import { normalizeAnySpecialistArtifact, specialistDescriptor, specialistTypesForLayer } from './domain/specialist-registry.mjs';
import { normalizeConcept2Result, normalizeFileImport } from './domain/activity-import.mjs';
import { enrichConcept2Source,localRowingDebrief,validRowingActivityId } from './domain/rowing-intelligence.mjs';
import { validateCustomProtocol, validatePerformanceTestPlan, validatePerformanceTestResult } from './domain/performance-tests.mjs';
import { buildAdaptationHandoff, proposalToAdaptationDecision, validateAdaptationProposal } from './domain/adaptation-handoff.mjs';
import { buildAthleteDataExport } from './domain/data-export.mjs';
import {validReviewRange} from './domain/journal-review-period.mjs';
import {recoveryRange} from './domain/recovery-sync.mjs';
import {handleRecoverySync} from './domain/recovery-sync-handler.mjs';

const SITE_ROOT = resolve(process.cwd(), 'site');
const TYPES = new Map([['.html','text/html; charset=utf-8'],['.css','text/css; charset=utf-8'],['.js','text/javascript; charset=utf-8'],['.svg','image/svg+xml'],['.png','image/png'],['.json','application/json; charset=utf-8']]);
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CSP = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

function firstHeader(value) {
  if (Array.isArray(value)) return value[0];
  return value;
}

function expectedOrigin(req, config) {
  if (config.publicOrigin) return new URL(config.publicOrigin).origin;
  const proto = String(firstHeader(req.headers['x-forwarded-proto']) || 'http').split(',')[0].trim();
  const host = String(firstHeader(req.headers.host) || '').trim();
  return host ? `${proto}://${host}` : null;
}

function writeOriginAllowed(req, config) {
  if (!MUTATING.has(req.method || '')) return true;
  if (String(firstHeader(req.headers['sec-fetch-site']) || '').toLowerCase() === 'cross-site') return false;
  const origin = firstHeader(req.headers.origin);
  if (!origin) return true;
  const expected = expectedOrigin(req, config);
  if (!expected) return false;
  try { return new URL(origin).origin === expected; } catch { return false; }
}

function coachActionAllowed(method, pathname) {
  if (!MUTATING.has(method || '')) return true;
  if (method === 'PUT' && pathname === '/api/v1/planning/active') return true;
  if (method === 'POST' && pathname === '/api/v1/planning/import') return true;
  if (method === 'POST' && pathname === '/api/v1/adaptation/evaluate') return true;
  if (method === 'POST' && pathname === '/api/v1/adaptation/proposals') return true;
  if (method === 'POST' && /^\/api\/v1\/adaptation\/[^/]+\/apply$/.test(pathname)) return true;
  if (method === 'PUT' && /^\/api\/v1\/completed-sessions\/[^/]+\/coach-note$/.test(pathname)) return true;
  if (method === 'POST' && pathname === '/api/v1/tests/protocols') return true;
  if (method === 'POST' && pathname === '/api/v1/tests') return true;
  if (method === 'PUT' && /^\/api\/v1\/tests\/[^/]+\/result$/.test(pathname)) return true;
  return false;
}

function localDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function concept2Linked(config, athleteId) {
  return Boolean(config.concept2?.accessToken && config.concept2?.athleteId === athleteId);
}

function safeAsset(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const candidate = resolve(SITE_ROOT, rel);
  if (candidate !== SITE_ROOT && !candidate.startsWith(`${SITE_ROOT}${sep}`)) return null;
  return candidate;
}

async function serveAsset(req, res, pathname) {
  if (!['GET','HEAD'].includes(req.method)) return false;
  let path = safeAsset(pathname);
  if (!path) return false;
  try {
    let meta = await stat(path);
    if (meta.isDirectory()) { path = resolve(path, 'index.html'); meta = await stat(path); }
    if (!meta.isFile()) return false;
    res.writeHead(200, {
      'Content-Type': TYPES.get(extname(path).toLowerCase()) || 'application/octet-stream',
      'Content-Length': String(meta.size),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': CSP
    });
    if (req.method === 'HEAD') return res.end(), true;
    createReadStream(path).pipe(res);
    return true;
  } catch { return false; }
}

function artifactsForLayer(records, layer) {
  const allowed = new Set(specialistTypesForLayer(layer));
  return (records || []).filter(record => allowed.has(record.artifact_type));
}

export function createApplication({ config, repository }) {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, status: config.appStatus });
      if (config.appStatus !== 'active') return sendJson(res, 503, { error: 'application_inactive' });

      // First SSO acceptance only: no repository call, not even auto-registration.
      if (config.personal?.preview) {
        if (req.method !== 'GET' || url.pathname !== '/api/v1/deployment-check') return sendJson(res, 503, { error: 'private_preview' });
        if (!resolveIdentity(req, config)) return sendJson(res, 401, { error: 'unauthorized' });
        return sendJson(res, 200, { status: 'PRIVATE_PREVIEW_AUTH_PASS' }, {'Cache-Control':'no-store'});
      }

      if (!url.pathname.startsWith('/api/')) {
        if (await serveAsset(req, res, url.pathname)) return;
        return sendText(res, 404, 'Not Found');
      }

      if (url.pathname === '/api/v1/recovery-sync') return handleRecoverySync(req,res,url,config,repository);
      if (!writeOriginAllowed(req, config)) return sendJson(res, 403, { error: 'cross_site_write_rejected' });

      const legacyP1IngestMatch = url.pathname.match(/^\/api\/v1\/internal\/p1\/artifacts\/([^/]+)$/);
      const genericIngestMatch = url.pathname.match(/^\/api\/v1\/internal\/specialists\/artifacts\/([^/]+)$/);
      const ingestMatch = genericIngestMatch || legacyP1IngestMatch;
      if (req.method === 'POST' && ingestMatch) {
        if (!config.specialist?.serviceSecret) return sendJson(res, 503, { error: 'specialist_service_disabled' });
        if (!specialistIngestAuthorized(req, config)) return sendJson(res, 401, { error: 'unauthorized_specialist_service' });
        const artifactType = decodeURIComponent(ingestMatch[1]);
        const descriptor = specialistDescriptor(artifactType);
        if (!descriptor || (legacyP1IngestMatch && descriptor.layer !== 'p1')) return sendJson(res, 404, { error: 'unsupported_specialist_artifact_type' });
        const body = await readJson(req, 512 * 1024);
        const targetAthleteId = String(body.athlete_id || '').trim();
        if (!targetAthleteId) return sendJson(res, 400, { error: 'athlete_id_required' });
        if (!await repository.athleteExists(targetAthleteId)) return sendJson(res, 404, { error: 'athlete_not_found' });
        const { artifact, errors, definition, layer, skill } = normalizeAnySpecialistArtifact(artifactType, targetAthleteId, body.artifact);
        if (errors.length) return sendJson(res, 400, { error: 'invalid_specialist_artifact', details: errors });
        const record = await repository.saveSpecialistArtifact(targetAthleteId, artifactType, artifact, 'service:skillz');
        return sendJson(res, 201, { record: { ...record, definition, layer, skill } });
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/internal/specialists/generate') {
        if (!config.specialist?.serviceSecret) return sendJson(res, 503, { error: 'specialist_service_disabled' });
        if (!specialistIngestAuthorized(req, config)) return sendJson(res, 401, { error: 'unauthorized_specialist_service' });
        const body = await readJson(req, 128 * 1024);
        const targetAthleteId = String(body.athlete_id || '').trim();
        if (!targetAthleteId) return sendJson(res, 400, { error: 'athlete_id_required' });
        if (!await repository.athleteExists(targetAthleteId)) return sendJson(res, 404, { error: 'athlete_not_found' });
        const snapshot = await buildAthleteSnapshot(repository, targetAthleteId);
        const result = await produceSpecialistArtifacts({
          athleteId: targetAthleteId,
          trigger: String(body.trigger || ''),
          requestedTypes: Array.isArray(body.requested_types) ? body.requested_types : [],
          snapshot,
          config,
          repository
        });
        if (result.status === 'rejected') return sendJson(res, 400, result);
        if (result.status === 'failed') return sendJson(res, 502, result);
        if (result.status === 'partial') return sendJson(res, 207, result);
        return sendJson(res, 201, result);
      }

      const identity = resolveIdentity(req, config);
      if (!identity) return sendJson(res, 401, { error: 'unauthorized' });

      let principal;
      if (typeof repository.resolvePrincipal === 'function') {
        principal = await repository.resolvePrincipal(identity);
      } else {
        await repository.ensureAthlete(identity);
        principal = { ...identity, role: 'athlete' };
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/me') return sendJson(res, 200, principal);

      if (req.method === 'GET' && url.pathname === '/api/v1/coach/athletes') {
        if (principal.role !== 'coach') return sendJson(res, 403, { error: 'coach_role_required' });
        return sendJson(res, 200, { athletes: await repository.listCoachAthletes(principal.subject) });
      }

      const requestedAthleteId = String(firstHeader(req.headers['x-sam-target-athlete']) || '').trim();
      let athleteId;
      if (principal.role === 'coach') {
        if (!requestedAthleteId) return sendJson(res, 400, { error: 'athlete_target_required' });
        if (!await repository.coachCanAccess(principal.subject, requestedAthleteId)) {
          return sendJson(res, 403, { error: 'athlete_scope_forbidden' });
        }
        athleteId = requestedAthleteId;
        if (!coachActionAllowed(req.method, url.pathname)) {
          await repository.audit(
            athleteId,
            principal.subject,
            'coach.api_denied',
            'api_route',
            url.pathname,
            { method: req.method || 'GET', reason: 'athlete_authored_or_unsupported_write' }
          );
          return sendJson(res, 403, { error: 'coach_action_forbidden' });
        }
        await repository.audit(
          athleteId,
          principal.subject,
          'coach.api_access',
          'api_route',
          url.pathname,
          { method: req.method || 'GET' }
        );
      } else {
        athleteId = principal.athleteId;
        if (requestedAthleteId && requestedAthleteId !== athleteId) {
          return sendJson(res, 403, { error: 'athlete_scope_forbidden' });
        }
      }
      if(req.method==='GET'&&url.pathname==='/api/v1/journal/recovery'){
        if(principal.role!=='athlete')return sendJson(res,403,{error:'recovery_owner_required'});
        const range=recoveryRange(url.searchParams);if(!range)return sendJson(res,400,{error:'invalid_recovery_range'});
        return sendJson(res,200,await repository.listRecoverySessions(athleteId,range));
      }
      if(req.method==='GET'&&url.pathname==='/api/v1/journal/reviews'){
        if(principal.role!=='athlete')return sendJson(res,403,{error:'journal_review_owner_required'});
        const keys=['from','through','kind','history','limit'];
        if([...url.searchParams.keys()].some(k=>!keys.includes(k)||url.searchParams.getAll(k).length!==1))return sendJson(res,400,{error:'invalid_review_range'});
        const hist=url.searchParams.get('history');
        if(hist!==null&&!['0','1'].includes(hist))return sendJson(res,400,{error:'invalid_review_range'});
        const args={from:url.searchParams.get('from'),through:url.searchParams.get('through'),kind:url.searchParams.get('kind')??undefined,include_history:hist==='1',limit:Number(url.searchParams.get('limit')??10)};
        if(!validReviewRange(args))return sendJson(res,400,{error:'invalid_review_range'});
        return sendJson(res,200,await repository.listPeriodReviews(athleteId,args),{'Cache-Control':'private, no-store'});
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/wellness/longitudinal') {
        if(principal.role!=='athlete')return sendJson(res,403,{error:'wellness_owner_required'});
        if([...url.searchParams.keys()].some(k=>!['years','through'].includes(k))||['years','through'].some(k=>url.searchParams.getAll(k).length>1))return sendJson(res,400,{error:'invalid_wellness_longitudinal_range'});
        const data=await repository.listWellnessLongitudinal(athleteId,{years:url.searchParams.get('years'),through:url.searchParams.get('through')});
        if(!data)return sendJson(res,400,{error:'invalid_wellness_longitudinal_range'});
        return sendJson(res,200,data,{'Cache-Control':'private, no-store'});
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/wellness/analytics') {
        if (principal.role !== 'athlete') return sendJson(res,403,{error:'wellness_owner_required'});
        if ([...url.searchParams.keys()].some(k=>!['days','through'].includes(k))||['days','through'].some(k=>url.searchParams.getAll(k).length>1)) return sendJson(res,400,{error:'invalid_wellness_analytics_range'});
        const data=await repository.listWellnessAnalytics(athleteId,{days:url.searchParams.get('days'),through:url.searchParams.get('through')});
        if(!data)return sendJson(res,400,{error:'invalid_wellness_analytics_range'});
        return sendJson(res,200,data,{'Cache-Control':'private, no-store'});
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/wellness') {
        if (principal.role !== 'athlete') return sendJson(res, 403, {error:'wellness_owner_required'});
        const data = await repository.listWellness(athleteId, {from:url.searchParams.get('from'),through:url.searchParams.get('through')});
        if (!data) return sendJson(res,400,{error:'invalid_wellness_range'});
        return sendJson(res,200,data,{'Cache-Control':'private, no-store'});
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/data/export') {
        const exportId = randomUUID();
        const source = await repository.getAthleteDataExportSource(athleteId, { includeWellness: principal.role === 'athlete',includeReviews:principal.role==='athlete' });
        const dataExport = buildAthleteDataExport({ athleteId, exportId, source });
        await repository.audit(
          athleteId,
          identity.subject,
          'data.exported',
          'athlete_data_export',
          exportId,
          {
            actor_role: principal.role,
            provider_raw_files_included: false,
            record_counts: dataExport.manifest.record_counts
          }
        );
        return sendJson(res, 200, dataExport, {
          'Content-Disposition': `attachment; filename="sport-athlete-data-export-${localDate()}.json"`
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/athlete/profile') return sendJson(res, 200, { profile: await repository.getProfile(athleteId) });
      if (req.method === 'PUT' && url.pathname === '/api/v1/athlete/profile') {
        const body = await readJson(req);
        const profile = {
          ...body,
          ...commonEnvelope(athleteId),
          profile_version: Number(body.profile_version || 1),
          valid_from: new Date().toISOString()
        };
        if (!profile.sport || !profile.discipline || !profile.age_band || !('availability' in profile)) return sendJson(res, 400, { error: 'profile_missing_required_fields' });
        return sendJson(res, 200, { profile: await repository.putProfile(athleteId, profile, identity.subject) });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/goals') return sendJson(res, 200, { goals: await repository.getGoals(athleteId) });
      if (req.method === 'POST' && url.pathname === '/api/v1/goals') {
        const body = await readJson(req);
        if (!new Set(['outcome','performance','process']).has(body.goal_type) || !String(body.description || '').trim()) return sendJson(res, 400, { error: 'invalid_goal' });
        return sendJson(res, 201, { goal: await repository.createGoal(athleteId, body, identity.subject) });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/planning/imports') {
        return sendJson(res, 200, { imports: await repository.listPlanImports(athleteId, url.searchParams.get('limit')) });
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/planning/import') {
        const body = await readJson(req, 2 * 1024 * 1024);
        const normalized = normalizeCanonicalPlanImportBundle(body);
        if (normalized.errors.length) return sendJson(res, 422, { error: 'invalid_plan_import', details: normalized.errors });
        if (normalized.athleteId !== athleteId) {
          return sendJson(res, 422, { error: 'plan_athlete_mismatch', details: ['canonical athlete_id must match the authenticated target athlete'] });
        }
        const imported = await repository.importCanonicalPlanBundle(athleteId, normalized, identity.subject);
        return sendJson(res, imported.disposition === 'created' ? 201 : 200, { imported });
      }

      if (req.method === 'PUT' && url.pathname === '/api/v1/planning/active') {
        const body = await readJson(req, 512 * 1024);
        const errors = validatePlanPackage(body);
        if (errors.length) return sendJson(res, 400, { error: 'invalid_plan_package', details: errors });
        return sendJson(res, 200, { applied: await repository.applyPlanPackage(athleteId, body, identity.subject) });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/training/week') {
        const from = url.searchParams.get('from') || localDate();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return sendJson(res, 400, { error: 'invalid_from_date' });
        return sendJson(res, 200, { sessions: await repository.getWeekSessions(athleteId, from) });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/training/week-comparison') {
        const from = url.searchParams.get('from') || localDate();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return sendJson(res, 400, { error: 'invalid_from_date' });
        return sendJson(res, 200, await repository.getWeekComparison(athleteId, from));
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/context') return sendJson(res, 200, await repository.getContext(athleteId));
      if (req.method === 'GET' && url.pathname === '/api/v1/training/today') return sendJson(res, 200, { session: await repository.getTodaySession(athleteId) });
      if (req.method === 'GET' && url.pathname === '/api/v1/checkins/today') return sendJson(res, 200, { checkin: await repository.getTodayCheckin(athleteId) });

      if (req.method === 'GET' && url.pathname === '/api/v1/import/status') {
        return sendJson(res, 200, {
          concept2_configured: concept2Linked(config, athleteId),
          file_imports: { garmin: ['fit','tcx'], rp3: ['json','csv','tcx'] }
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/import/file') {
        const body = await readJson(req, 18 * 1024 * 1024);
        const normalized = await normalizeFileImport(body);
        const result = await repository.ingestActivity(athleteId, normalized, identity.subject);
        return sendJson(res, result.disposition === 'created' ? 201 : 200, result);
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/import/concept2/result') {
        const body = await readJson(req, 2 * 1024 * 1024);
        const normalized = normalizeConcept2Result(body.result || body);
        const result = await repository.ingestActivity(athleteId, normalized, identity.subject);
        return sendJson(res, result.disposition === 'created' ? 201 : 200, result);
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/import/concept2/sync') {
        if (!config.concept2?.accessToken) return sendJson(res, 503, { error: 'concept2_not_configured' });
        if (!concept2Linked(config, athleteId)) return sendJson(res, 403, { error: 'concept2_not_linked_to_athlete' });
        if(config.personal?.enabled&&!config.concept2.expectedUserId)return sendJson(res,409,{error:'concept2_owner_required'});
        const result=await repository.syncConcept2({athleteId,actor:identity.subject,config:config.concept2,explicitFrom:url.searchParams.get('from')});
        return sendJson(res,result.status==='PASS'?200:409,result.status==='PASS'?result:{...result,error:'concept2_review_required'});
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/journal') {
        const from = url.searchParams.get('from');
        const to = url.searchParams.get('to');
        return sendJson(res, 200, { activities: await repository.listJournal(athleteId, { from, to, limit: url.searchParams.get('limit') }) });
      }
      if(req.method==='GET'&&url.pathname==='/api/v1/journal/rowing-coverage'){
        if(principal.role!=='athlete')return sendJson(res,403,{error:'rowing_owner_required'});
        if(url.search)return sendJson(res,400,{error:'rowing_invalid_query'});
        return sendJson(res,200,{schema_version:1,basis:'up_to_400_recent_stored_sources_not_live_provider_coverage',rows:await repository.getRowingCoverage(athleteId)},{'Cache-Control':'private, no-store'});
      }
      const rowingMatch=url.pathname.match(/^\/api\/v1\/journal\/([^/]+)\/rowing(?:\/(concept2-refresh))?$/);
      if(rowingMatch&&((req.method==='GET'&&!rowingMatch[2])||(req.method==='POST'&&rowingMatch[2]))){
        if(!validRowingActivityId(rowingMatch[1])||[...url.searchParams.keys()].some(k=>k!=='detail'||url.searchParams.getAll(k).length!==1)||!['0','1',null].includes(url.searchParams.get('detail')))return sendJson(res,400,{error:'rowing_invalid_query'});
        if(rowingMatch[2]&&(principal.role!=='athlete'||!concept2Linked(config,athleteId)||!config.concept2.expectedUserId||!config.concept2.strokeReadEnabled))return sendJson(res,403,{error:'concept2_stroke_read_not_enabled_or_bound'});
        const evidence=await repository.getRowingEvidence(athleteId,rowingMatch[1]);
        if(!evidence)return sendJson(res,404,{error:'activity_not_found'});
        if(evidence.activity_type!=='indoor_rowing'||evidence.match_state==='review'||evidence.truncated)return sendJson(res,409,{error:'rowing_source_review_required'});
        const detail=url.searchParams.get('detail')==='1';
        if(rowingMatch[2]){
          const sources=evidence.sources.filter(s=>s.provider==='concept2');
          if(sources.length!==1)return sendJson(res,409,{error:'concept2_source_ambiguous_or_missing'});
          return sendJson(res,200,{schema_version:1,activity_id:evidence.id,reports:[await enrichConcept2Source({source:sources[0],config:config.concept2,athleteId,detail})]},{'Cache-Control':'private, no-store'});
        }
        return sendJson(res,200,{schema_version:1,activity_id:evidence.id,multiple_sources:evidence.sources.length>1,reports:evidence.sources.map(s=>localRowingDebrief(s,{detail}))},{'Cache-Control':'private, no-store'});
      }
      const coachNoteMatch = url.pathname.match(/^\/api\/v1\/completed-sessions\/([^/]+)\/coach-note$/);
      if (req.method === 'PUT' && coachNoteMatch) {
        if (principal.role !== 'coach') return sendJson(res, 403, { error: 'coach_role_required' });
        const body = await readJson(req);
        const notes = await repository.saveCoachSessionNote(athleteId, coachNoteMatch[1], body.note, principal.subject);
        return sendJson(res, 200, { notes });
      }

      const journalMatch = url.pathname.match(/^\/api\/v1\/journal\/([^/]+)$/);
      if (req.method === 'PUT' && journalMatch) {
        const body = await readJson(req);
        const activity = await repository.saveJournalEntry(athleteId, journalMatch[1], body, identity.subject);
        return sendJson(res, 200, { activity });
      }
      const mergeMatch = url.pathname.match(/^\/api\/v1\/journal\/([^/]+)\/merge$/);
      if (req.method === 'POST' && mergeMatch) {
        const body = await readJson(req);
        const duplicateId = String(body.duplicate_activity_id || '').trim();
        if (!duplicateId) return sendJson(res, 400, { error: 'duplicate_activity_id_required' });
        const activity = await repository.mergeActivities(athleteId, mergeMatch[1], duplicateId, identity.subject);
        return sendJson(res, 200, { activity });
      }

      for (const layer of ['p1', 'p2']) {
        if (req.method === 'GET' && url.pathname === `/api/v1/${layer}/types`) return sendJson(res, 200, { types: specialistTypesForLayer(layer) });
        if (req.method === 'GET' && url.pathname === `/api/v1/${layer}/artifacts/latest`) {
          const records = await repository.getLatestSpecialistArtifacts(athleteId);
          return sendJson(res, 200, { artifacts: artifactsForLayer(records, layer) });
        }
        const historyMatch = url.pathname.match(new RegExp(`^/api/v1/${layer}/artifacts/([^/]+)/history$`));
        if (req.method === 'GET' && historyMatch) {
          const artifactType = decodeURIComponent(historyMatch[1]);
          const descriptor = specialistDescriptor(artifactType);
          if (!descriptor || descriptor.layer !== layer) return sendJson(res, 404, { error: 'unsupported_specialist_artifact_type' });
          return sendJson(res, 200, { artifacts: await repository.getSpecialistArtifactHistory(athleteId, artifactType, url.searchParams.get('limit')) });
        }
        const artifactMatch = url.pathname.match(new RegExp(`^/api/v1/${layer}/artifacts/([^/]+)$`));
        if (req.method === 'GET' && artifactMatch) {
          const artifactType = decodeURIComponent(artifactMatch[1]);
          const descriptor = specialistDescriptor(artifactType);
          if (!descriptor || descriptor.layer !== layer) return sendJson(res, 404, { error: 'unsupported_specialist_artifact_type' });
          return sendJson(res, 200, { artifact: await repository.getLatestSpecialistArtifact(athleteId, artifactType) });
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/checkins') {
        const body = await readJson(req);
        const checkin = { ...body, ...commonEnvelope(athleteId), local_date: localDate() };
        for (const field of ['sleep_quality_1_5','fatigue_1_5','soreness_1_5','stress_1_5','motivation_1_5']) if (!(field in checkin)) checkin[field] = null;
        checkin.pain_locations ||= [];
        checkin.illness_symptoms ||= [];
        checkin.objective_metrics ||= [];
        const errors = validateCheckin(checkin);
        if (errors.length) return sendJson(res, 400, { error: 'invalid_checkin', details: errors });
        return sendJson(res, 201, { checkin: await repository.saveCheckin(athleteId, checkin, identity.subject) });
      }

      const completionMatch = url.pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/complete$/);
      if (req.method === 'POST' && completionMatch) {
        const plannedSessionId = completionMatch[1];
        const body = await readJson(req);
        const completed = {
          ...body,
          ...commonEnvelope(athleteId, { sourceRefs: ['manual:athlete-entry'] }),
          completed_session_id: body.completed_session_id || randomUUID(),
          planned_session_id: plannedSessionId,
          athlete_authored_by_subject: identity.subject,
          session_load: Number(body.duration_min) * Number(body.session_rpe)
        };
        const errors = validateCompletedSession(completed);
        if (errors.length) return sendJson(res, 400, { error: 'invalid_completed_session', details: errors });
        return sendJson(res, 201, { completed_session: await repository.completeSession(athleteId, plannedSessionId, completed, identity.subject) });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/tests/protocols') {
        return sendJson(res, 200, { protocols: await repository.listTestProtocols(athleteId) });
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/tests/protocols') {
        const body = await readJson(req, 512 * 1024);
        const errors = validateCustomProtocol(body);
        if (errors.length) return sendJson(res, 422, { error: 'invalid_test_protocol', details: errors });
        const protocol = await repository.saveCustomTestProtocol(athleteId, body, identity.subject);
        return sendJson(res, 201, { protocol });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/tests') {
        return sendJson(res, 200, { tests: await repository.listPerformanceTests(athleteId, url.searchParams.get('limit')) });
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/tests') {
        const body = await readJson(req, 512 * 1024);
        const errors = validatePerformanceTestPlan(body);
        if (errors.length) return sendJson(res, 422, { error: 'invalid_performance_test_plan', details: errors });
        const test = await repository.planPerformanceTest(athleteId, body, identity.subject);
        return sendJson(res, 201, { test });
      }

      const testResultMatch = url.pathname.match(/^\/api\/v1\/tests\/([^/]+)\/result$/);
      if (req.method === 'PUT' && testResultMatch) {
        const test = await repository.getPerformanceTest(athleteId, testResultMatch[1]);
        if (!test) return sendJson(res, 404, { error: 'performance_test_not_found' });
        const body = await readJson(req, 1024 * 1024);
        const errors = validatePerformanceTestResult(body, test.protocol);
        if (errors.length) return sendJson(res, 422, { error: 'invalid_performance_test_result', details: errors });
        return sendJson(res, 200, { test: await repository.performPerformanceTest(athleteId, test.test_id, body, identity.subject) });
      }

      const testDetailMatch = url.pathname.match(/^\/api\/v1\/tests\/([^/]+)$/);
      if (req.method === 'GET' && testDetailMatch) {
        const test = await repository.getPerformanceTest(athleteId, testDetailMatch[1]);
        if (!test) return sendJson(res, 404, { error: 'performance_test_not_found' });
        return sendJson(res, 200, { test });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/adaptation/handoff') {
        const from = url.searchParams.get('from') || localDate();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return sendJson(res, 400, { error: 'invalid_handoff_from_date' });
        const handoff = await buildAdaptationHandoff(repository, athleteId, from);
        await repository.audit(athleteId, identity.subject, 'adaptation.handoff_exported', 'adaptation_handoff', handoff.handoff_id, {
          from: handoff.window.from,
          to: handoff.window.to,
          source_ref_count: handoff.source_refs.length
        });
        return sendJson(res, 200, { handoff });
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/adaptation/proposals') {
        const body = await readJson(req, 1024 * 1024);
        const errors = validateAdaptationProposal(body, { athleteId });
        if (errors.length) return sendJson(res, 422, { error: 'invalid_adaptation_proposal', details: errors });

        const handoff = await buildAdaptationHandoff(repository, athleteId, body.handoff_from);
        if (handoff.handoff_id !== body.handoff_id) {
          return sendJson(res, 409, {
            error: 'adaptation_handoff_changed',
            current_handoff_id: handoff.handoff_id
          });
        }

        if (body.revised_plan != null) {
          const revisionErrors = validateSessionRevisionCommand(body.revised_plan);
          if (revisionErrors.length) return sendJson(res, 422, { error: 'unsupported_plan_revision', details: revisionErrors });
        }

        const decision = proposalToAdaptationDecision(body, handoff);
        const decisionErrors = validateAdaptationDecision(decision);
        if (decisionErrors.length) return sendJson(res, 422, { error: 'invalid_adaptation_proposal', details: decisionErrors });
        const saved = await repository.saveAdaptation(athleteId, decision, identity.subject);
        await repository.audit(athleteId, identity.subject, 'adaptation.proposal_imported', 'adaptation_decision', saved.adaptation_decision_id, {
          external_proposal_id: body.proposal_id,
          handoff_id: handoff.handoff_id,
          has_revision: Boolean(body.revised_plan)
        });
        return sendJson(res, 201, { decision: saved });
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/adaptation/evaluate') {
        const snapshot = await buildAthleteSnapshot(repository, athleteId);
        let decision;
        try {
          decision = await evaluateAdaptation({ athleteId, snapshot, config });
        } catch (error) {
          decision = await evaluateAdaptation({ athleteId, snapshot, config: { ...config, skillz: { adaptationUrl: '', token: '' } } });
          decision.uncertainties.push(`external adaptation service failure: ${error.message}`);
          decision.trigger = 'adaptation_service_failure';
        }
        return sendJson(res, 201, { decision: await repository.saveAdaptation(athleteId, decision, identity.subject) });
      }

      const applyMatch = url.pathname.match(/^\/api\/v1\/adaptation\/([^/]+)\/apply$/);
      if (req.method === 'POST' && applyMatch) {
        const record = await repository.getAdaptationById(athleteId, applyMatch[1]);
        if (!record) return sendJson(res, 404, { error: 'adaptation_decision_not_found' });
        if (record.applied_at) return sendJson(res, 409, { error: 'adaptation_decision_already_applied' });
        const command = record.decision.revised_plan;
        const errors = validateSessionRevisionCommand(command);
        if (errors.length) return sendJson(res, 422, { error: 'unsupported_plan_revision', details: errors });
        return sendJson(res, 200, { revision: await repository.applySessionRevision(athleteId, applyMatch[1], command, identity.subject) });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/adaptation/latest') {
        const decision = await repository.getLatestAdaptation(athleteId);
        if (!decision) return sendJson(res, 200, { decision: null });
        const record = await repository.getAdaptationById(athleteId, decision.adaptation_decision_id);
        return sendJson(res, 200, {
          decision: {
            ...decision,
            applied_at: record?.applied_at || null,
            applied_by_subject: record?.applied_by_subject || null
          }
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/adaptation/history') {
        const decisions = await repository.getAdaptationHistory(athleteId, url.searchParams.get('limit'));
        const enriched = await Promise.all(decisions.map(async decision => {
          const record = await repository.getAdaptationById(athleteId, decision.adaptation_decision_id);
          return {
            ...decision,
            applied_at: record?.applied_at || null,
            applied_by_subject: record?.applied_by_subject || null
          };
        }));
        return sendJson(res, 200, { decisions: enriched });
      }

      return sendJson(res, 404, { error: 'not_found' });
    } catch (error) {
      console.error(error);
      return sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'internal_error' });
    }
  };
}
