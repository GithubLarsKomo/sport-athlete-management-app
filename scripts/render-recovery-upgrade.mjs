// Offline, exact 015 -> 016 migration renderer. No database or credentials.
import {loadMigrations} from '../src/persistence/migration-source.mjs';
const files=await loadMigrations();
if(files.length!==16||files[14].name!=='015_journal_period_reviews.sql'||files[15].name!=='016_autonomic_recovery_sessions.sql')throw Error('RECOVERY_MIGRATION_REVISION');
const m=files[15],quote=s=>"'"+s.replaceAll("'","''")+"'";
if(m.statements.length!==2||!/^CREATE TABLE public\.autonomic_recovery_sessions\s*\(/.test(m.statements[0])||!/^CREATE INDEX autonomic_recovery_athlete_date ON public\.autonomic_recovery_sessions\s*\(/.test(m.statements[1]))throw Error('RECOVERY_MIGRATION_STATEMENTS');
const values=list=>list.map(f=>'('+quote(f.name)+','+quote(f.digest)+')').join(',');
const ledgerCheck=list=>"(SELECT count(*) FROM public.schema_migrations)<>"+list.length+" OR EXISTS(SELECT 1 FROM (VALUES "+values(list)+") v(name,digest) LEFT JOIN public.schema_migrations m ON m.migration_name=v.name WHERE m.sha256 IS DISTINCT FROM v.digest)";
console.log([
'\\set ON_ERROR_STOP on','BEGIN;',"SET LOCAL lock_timeout='5s';","SET LOCAL statement_timeout='60s';",
"SELECT pg_advisory_xact_lock(hashtext('sport-athlete-management-app:migrations'));",
"DO $guard$ BEGIN IF current_database()<>'sport_athlete' OR pg_is_in_recovery() OR current_setting('server_version_num')::int NOT BETWEEN 180000 AND 189999 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database())<>'sport_athlete_migrator' OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_migrator' AND rolcanlogin) THEN RAISE EXCEPTION 'RECOVERY_TARGET_HOLD'; END IF; END $guard$;",
"SELECT EXISTS(SELECT 1 FROM public.schema_migrations WHERE migration_name='016_autonomic_recovery_sessions.sql') AS already_applied \\gset",
'\\if :already_applied','\\else',
"DO $guard$ BEGIN IF "+ledgerCheck(files.slice(0,15))+" OR (SELECT count(*) FROM pg_tables WHERE schemaname='public')<>31 THEN RAISE EXCEPTION 'RECOVERY_LEDGER_HOLD'; END IF; END $guard$;",
'SET LOCAL ROLE sport_athlete_migrator;',...m.statements.map(s=>s+';'),
'INSERT INTO public.schema_migrations(migration_name,sha256) VALUES ('+quote(m.name)+','+quote(m.digest)+');','RESET ROLE;',
'REVOKE ALL ON public.autonomic_recovery_sessions FROM PUBLIC;',
'GRANT SELECT, INSERT, UPDATE, DELETE ON public.autonomic_recovery_sessions TO sport_athlete_app;',
'\\endif',
"DO $guard$ BEGIN IF "+ledgerCheck(files)+" OR (SELECT count(*) FROM pg_tables WHERE schemaname='public')<>32 OR EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tableowner<>'sport_athlete_migrator') OR NOT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='autonomic_recovery_sessions' AND tableowner='sport_athlete_migrator') OR NOT has_table_privilege('sport_athlete_app','public.autonomic_recovery_sessions','SELECT') OR NOT has_table_privilege('sport_athlete_app','public.autonomic_recovery_sessions','INSERT') OR NOT has_table_privilege('sport_athlete_app','public.autonomic_recovery_sessions','UPDATE') OR NOT has_table_privilege('sport_athlete_app','public.autonomic_recovery_sessions','DELETE') OR has_table_privilege('sport_athlete_app','public.autonomic_recovery_sessions','TRUNCATE,TRIGGER,REFERENCES') THEN RAISE EXCEPTION 'RECOVERY_SCHEMA_ACL_HOLD'; END IF; END $guard$;",
'COMMIT;', "SELECT 'SPORT_AUTONOMIC_RECOVERY_MIGRATION_016=PASS';"
].join('\n'));
