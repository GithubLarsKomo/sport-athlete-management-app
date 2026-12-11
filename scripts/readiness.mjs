import { loadConfig } from '../src/config.mjs';
import { createDatabase } from '../src/persistence/db.mjs';
import { localManifest, probeTarget } from './garmin-release-preflight.mjs';
import postgres from 'postgres';

let db,sql;
try {
  const config = loadConfig();
  if (config.personal.enabled) {
    sql=postgres(config.db.url,{max:1,connect_timeout:10,idle_timeout:5,prepare:false});
    // With no athlete parameter, verifies target role/version and exact schema
    // without requiring a Garmin binding or reading personal data.
    const result=await probeTarget(sql,await localManifest(),'');
    if (result.status!=='PREPARATION_REQUIRED'||result.reason!=='ATHLETE_NOT_CONFIGURED') throw new Error('PERSONAL_SCHEMA_NOT_READY');
    if (config.personal.preview) {
      const [row]=await sql.unsafe("SELECT NOT EXISTS(SELECT 1 FROM athletes) AND NOT EXISTS(SELECT 1 FROM app_principals) AND NOT EXISTS(SELECT 1 FROM garmin_personal_bindings) AS empty");
      if (row?.empty!==true) throw new Error('PREVIEW_TARGET_NOT_EMPTY');
    }
  } else {
    db=createDatabase(config);
    await db.query('SELECT 1 AS ok');
  }
  console.log('READY');
} catch {
  console.error('NOT_READY');
  process.exitCode = 1;
} finally {
  if(db)await db.close().catch(()=>{});
  if(sql)await sql.end({timeout:5}).catch(()=>{});
}
