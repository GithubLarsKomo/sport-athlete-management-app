import { createActivityRepository } from './activity-repository.mjs';
import { GarminError } from '../domain/garmin-fit-archive.mjs';

const fail = code => { throw new GarminError(code); };
const isId = x => typeof x === 'string' && /^[1-9][0-9]{0,19}$/.test(x);
const validAthlete = x => typeof x === 'string' && /^[A-Za-z0-9_.:@-]{1,64}$/.test(x);
const actor = 'operator:garmin-personal-api';

export async function assertActive(db, athleteId, lock = false) {
  if (!validAthlete(athleteId)) fail('ATHLETE_ID');
  const rows = await db.query('SELECT id FROM athletes WHERE id=? AND active=TRUE'+(lock?' FOR UPDATE':''), [athleteId]);
  if (rows.length !== 1) fail('ATHLETE_NOT_ACTIVE');
}
export function validateGarminIncoming(incoming,referenceId) {
  if (incoming.provider !== 'garmin' || incoming.rawPayload?.garmin_connect_activity_id !== referenceId ||
      !/^[a-f0-9]{64}$/.test(incoming.rawSha256 || '') ||
      typeof incoming.externalActivityId !== 'string' || !incoming.externalActivityId ||
      incoming.externalActivityId.length > 191 || !incoming.activityType ||
      !Number.isFinite(Date.parse(incoming.startedAt)) || !Number.isFinite(incoming.durationS) ||
      incoming.durationS <= 0) fail('FIT_IMPORT_SHAPE');
}
export async function persistGarminActivity(conn,athleteId,incoming,referenceId) {
  validateGarminIncoming(incoming,referenceId);
  // A global cloud ID cannot be assigned to two athlete accounts.
  // No identity or payload from the conflicting account is returned.
  const owner = await conn.query(
    'SELECT id FROM activity_sources WHERE garmin_connect_activity_id=? AND athlete_id<>?', [referenceId,athleteId]);
  if(owner.length) fail('CLOUD_ATHLETE_CONFLICT');
  const matches = await conn.query(
    "SELECT id, raw_sha256, external_activity_id, garmin_connect_activity_id FROM activity_sources WHERE athlete_id=? AND provider='garmin' AND (garmin_connect_activity_id=? OR external_activity_id=? OR raw_sha256=?) FOR UPDATE",
    [athleteId,referenceId,incoming.externalActivityId,incoming.rawSha256]);
  if(matches.length>1) fail('IDENTITY_CONFLICT');
  let disposition;
  if(matches.length===1) {
    const row=matches[0];
    if(row.raw_sha256.trim()!==incoming.rawSha256 ||
        (row.garmin_connect_activity_id && row.garmin_connect_activity_id!==referenceId)) fail('SOURCE_REVISION_CONFLICT');
    if(!row.garmin_connect_activity_id) {
      await conn.query('UPDATE activity_sources SET garmin_connect_activity_id=? WHERE id=? AND athlete_id=?',
        [referenceId,row.id,athleteId]);
      await conn.query("INSERT INTO audit_log (athlete_id,actor_subject,event_type,entity_type,entity_id,details_json) VALUES (?,?,'activity.garmin_identity_linked','activity_source',?,?::text::jsonb)",
        [athleteId,actor,row.id,JSON.stringify({provider:'garmin',garmin_connect_activity_id:referenceId})]);
      disposition='linked_existing';
    } else disposition='exact_duplicate';
  } else {
    // The existing journal importer participates in this same transaction.
    const repo=createActivityRepository({query:(...args)=>conn.query(...args),transaction:fn=>fn(conn)});
    const result=await repo.ingestActivity(athleteId,{...incoming,garminCloudId:referenceId},actor);
    if (!['created','review','auto_merged'].includes(result.disposition)) fail('UNEXPECTED_IMPORT_DISPOSITION');
    disposition=result.disposition;
  }

  return disposition;
}
class PreviewRollback extends Error {
  constructor(result) { super('PREVIEW_ROLLBACK'); this.result=result; }
}

export async function importGarminPilot({db, client, athleteId, referenceId, apply=false}) {
  if (!isId(referenceId)) fail('REFERENCE_ID');
  if (typeof apply !== 'boolean') fail('IMPORT_MODE');
  await assertActive(db,athleteId);
  const bound=await db.query('SELECT athlete_id FROM garmin_personal_bindings WHERE athlete_id=?',[athleteId]);
  if(bound.length)fail('USE_BOUND_WINDOW_IMPORT');
  // Operator must choose an activity known to belong to their own account.
  // Limit scope to one explicit item in the authenticated latest page.
  const ids = await client.listPage({start:0,limit:20});
  if (!ids.includes(referenceId)) fail('ACCOUNT_REFERENCE_NOT_FOUND');
  const incoming = await client.downloadFit(referenceId);
  validateGarminIncoming(incoming,referenceId);

  try {
    return await db.transaction(async conn => {
      // Serialize all ingestion and privacy deletion for this athlete.
      await assertActive(conn,athleteId,true);
      const binding=await conn.query('SELECT athlete_id FROM garmin_personal_bindings WHERE athlete_id=?',[athleteId]);
      if(binding.length) fail('USE_BOUND_WINDOW_IMPORT');
      const disposition=await persistGarminActivity(conn,athleteId,incoming,referenceId);
      // This is an observation of the manual pilot, NOT a historical sync
      // high-water mark. No range is represented as fully imported.
      await conn.query("INSERT INTO activity_import_cursors (athlete_id,provider,cursor_key,cursor_value) VALUES (?,'garmin','last_manual_pilot',?) ON CONFLICT (athlete_id,provider,cursor_key) DO UPDATE SET cursor_value=EXCLUDED.cursor_value, updated_at=CURRENT_TIMESTAMP",
        [athleteId,JSON.stringify({version:1,activity_id:referenceId,checked_at:new Date().toISOString()})]);
      const result={status:'PASS',mode:apply?'apply':'preview',disposition,committed:apply};
      if(!apply) throw new PreviewRollback(result);
      return result;
    });
  } catch(e) {
    if(e instanceof PreviewRollback) return e.result;
    if(e instanceof GarminError) throw e;
    // Do not leak database errors with parameters or personal data.
    fail(e?.code==='23505'?'CONCURRENT_IDENTITY_CONFLICT':'DB_IMPORT_FAILED');
  }
}
