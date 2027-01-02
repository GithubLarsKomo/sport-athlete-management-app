// Offline, exact 014 -> 015 migration renderer. No database or credentials.
import {loadMigrations} from '../src/persistence/migration-source.mjs';
const all=await loadMigrations();
if(all.length!==16||all[15].name!=='016_autonomic_recovery_sessions.sql')throw Error('REVIEW_MIGRATION_HISTORY');
const files=all.slice(0,15);
if(files.length!==15||files[13].name!=='014_garmin_wellness.sql'||files[14].name!=='015_journal_period_reviews.sql')throw Error('REVIEW_MIGRATION_REVISION');
const m=files[14],quote=s=>"'"+s.replaceAll("'","''")+"'";
if(m.statements.length!==2||!/^CREATE TABLE public\.journal_period_reviews\s*\(/.test(m.statements[0])||!/^CREATE INDEX journal_period_reviews_athlete_date ON public\.journal_period_reviews\s*\(/.test(m.statements[1]))throw Error('REVIEW_MIGRATION_STATEMENTS');
const values=list=>list.map(f=>'('+quote(f.name)+','+quote(f.digest)+')').join(',');
const ledgerCheck=list=>"(SELECT count(*) FROM public.schema_migrations)<>"+list.length+" OR EXISTS(SELECT 1 FROM (VALUES "+values(list)+") v(name,digest) LEFT JOIN public.schema_migrations m ON m.migration_name=v.name WHERE m.sha256 IS DISTINCT FROM v.digest)";
console.log([
'\\set ON_ERROR_STOP on','BEGIN;',"SET LOCAL lock_timeout='5s';","SET LOCAL statement_timeout='60s';",
"SELECT pg_advisory_xact_lock(hashtext('sport-athlete-management-app:migrations'));",
"DO $guard$ BEGIN IF current_database()<>'sport_athlete' OR pg_is_in_recovery() OR current_setting('server_version_num')::int NOT BETWEEN 180000 AND 189999 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database())<>'sport_athlete_migrator' OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_migrator' AND rolcanlogin) THEN RAISE EXCEPTION 'REVIEW_TARGET_HOLD'; END IF; END $guard$;",
"SELECT EXISTS(SELECT 1 FROM public.schema_migrations WHERE migration_name='015_journal_period_reviews.sql') AS already_applied \\gset",
'\\if :already_applied','\\else',
"DO $guard$ BEGIN IF "+ledgerCheck(files.slice(0,14))+" OR (SELECT count(*) FROM pg_tables WHERE schemaname='public')<>30 THEN RAISE EXCEPTION 'REVIEW_LEDGER_HOLD'; END IF; END $guard$;",
'SET LOCAL ROLE sport_athlete_migrator;',...m.statements.map(s=>s+';'),
'INSERT INTO public.schema_migrations(migration_name,sha256) VALUES ('+quote(m.name)+','+quote(m.digest)+');','RESET ROLE;',
'REVOKE ALL ON public.journal_period_reviews FROM PUBLIC;',
'GRANT SELECT, INSERT, UPDATE, DELETE ON public.journal_period_reviews TO sport_athlete_app;',
'\\endif',
"DO $guard$ BEGIN IF "+ledgerCheck(files)+" OR (SELECT count(*) FROM pg_tables WHERE schemaname='public')<>31 OR EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tableowner<>'sport_athlete_migrator') OR NOT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='journal_period_reviews' AND tableowner='sport_athlete_migrator') OR NOT has_table_privilege('sport_athlete_app','public.journal_period_reviews','SELECT') OR NOT has_table_privilege('sport_athlete_app','public.journal_period_reviews','INSERT') OR NOT has_table_privilege('sport_athlete_app','public.journal_period_reviews','UPDATE') OR NOT has_table_privilege('sport_athlete_app','public.journal_period_reviews','DELETE') OR has_table_privilege('sport_athlete_app','public.journal_period_reviews','TRUNCATE,TRIGGER,REFERENCES') THEN RAISE EXCEPTION 'REVIEW_SCHEMA_ACL_HOLD'; END IF; END $guard$;",
'COMMIT;', "SELECT 'SPORT_JOURNAL_REVIEW_MIGRATION_015=PASS';"
].join('\n'));
