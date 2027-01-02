// Offline, reviewed 013 -> 014 incremental migration; no credential access.
// Pipe the rendered script to psql as the existing database administrator.
import {loadMigrations} from '../src/persistence/migration-source.mjs';
const all=await loadMigrations();
if(all.length!==16||all[14].name!=='015_journal_period_reviews.sql'||all[15].name!=='016_autonomic_recovery_sessions.sql')throw Error('WELLNESS_MIGRATION_HISTORY_REVIEW_REQUIRED');
const files=all.slice(0,14);
if(files.length!==14||files[12].name!=='013_native_jsonb_shapes.sql'||files[13].name!=='014_garmin_wellness.sql')throw Error('WELLNESS_MIGRATION_REVISION');
const m=files[13],quote=s=>"'"+s.replaceAll("'","''")+"'";
if(m.statements.length!==3||m.statements.some(s=>!/^CREATE TABLE public\.garmin_wellness_(observations|coverage|sync)\s*\(/.test(s)))throw Error('WELLNESS_MIGRATION_STATEMENTS');
const expected=files.slice(0,13).map(f=>'('+quote(f.name)+','+quote(f.digest)+')').join(',');
const ledgerCheck="(SELECT count(*) FROM public.schema_migrations)<>13 OR EXISTS(SELECT 1 FROM (VALUES "+expected+") v(name,digest) LEFT JOIN public.schema_migrations m ON m.migration_name=v.name WHERE m.sha256 IS DISTINCT FROM v.digest)";
const finalExpected=files.map(f=>'('+quote(f.name)+','+quote(f.digest)+')').join(',');
const tables='public.garmin_wellness_observations, public.garmin_wellness_coverage, public.garmin_wellness_sync';
console.log([
'\\set ON_ERROR_STOP on','BEGIN;',"SET LOCAL lock_timeout='5s';","SET LOCAL statement_timeout='60s';",
"SELECT pg_advisory_xact_lock(hashtext('sport-athlete-management-app:migrations'));",
"DO $guard$ BEGIN IF current_database()<>'sport_athlete' OR pg_is_in_recovery() OR current_setting('server_version_num')::int NOT BETWEEN 180000 AND 189999 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database())<>'sport_athlete_migrator' OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_migrator' AND rolcanlogin) THEN RAISE EXCEPTION 'WELLNESS_TARGET_HOLD'; END IF; END $guard$;",
"SELECT EXISTS(SELECT 1 FROM public.schema_migrations WHERE migration_name='014_garmin_wellness.sql') AS already_applied \\gset",
'\\if :already_applied','\\else',
"DO $guard$ BEGIN IF "+ledgerCheck+" OR (SELECT count(*) FROM pg_tables WHERE schemaname='public')<>27 THEN RAISE EXCEPTION 'WELLNESS_LEDGER_HOLD'; END IF; END $guard$;",
'SET LOCAL ROLE sport_athlete_migrator;',
...m.statements.map(s=>s+';'),
'INSERT INTO public.schema_migrations(migration_name,sha256) VALUES ('+quote(m.name)+','+quote(m.digest)+');',
'RESET ROLE;',
'REVOKE ALL ON '+tables+' FROM PUBLIC;',
'GRANT SELECT, INSERT, UPDATE, DELETE ON '+tables+' TO sport_athlete_app;',
'\\endif',
"DO $guard$ BEGIN IF (SELECT count(*) FROM public.schema_migrations)<>14 OR EXISTS(SELECT 1 FROM (VALUES "+finalExpected+") v(name,digest) LEFT JOIN public.schema_migrations m ON m.migration_name=v.name WHERE m.sha256 IS DISTINCT FROM v.digest) OR (SELECT count(*) FROM pg_tables WHERE schemaname='public')<>30 OR (SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN ('garmin_wellness_observations','garmin_wellness_coverage','garmin_wellness_sync'))<>3 OR EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tableowner<>'sport_athlete_migrator') OR EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename IN ('garmin_wellness_observations','garmin_wellness_coverage','garmin_wellness_sync') AND (NOT has_table_privilege('sport_athlete_app',format('%I.%I',schemaname,tablename),'SELECT') OR NOT has_table_privilege('sport_athlete_app',format('%I.%I',schemaname,tablename),'INSERT') OR NOT has_table_privilege('sport_athlete_app',format('%I.%I',schemaname,tablename),'UPDATE') OR NOT has_table_privilege('sport_athlete_app',format('%I.%I',schemaname,tablename),'DELETE') OR has_table_privilege('sport_athlete_app',format('%I.%I',schemaname,tablename),'TRUNCATE,TRIGGER,REFERENCES'))) THEN RAISE EXCEPTION 'WELLNESS_SCHEMA_ACL_HOLD'; END IF; END $guard$;",
'COMMIT;', "SELECT 'SPORT_WELLNESS_MIGRATION_014=PASS';"
].join('\n'));
