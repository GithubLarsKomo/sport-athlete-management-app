// Offline SQL compiler, not a second migration source. No connection or credentials.
import { ledgerDDL, loadMigrations } from '../src/persistence/migration-source.mjs';
import { toPostgresQuery } from '../src/persistence/db.mjs';
import { jsonbNormalizationMigration, jsonbNormalizationStatements } from '../src/persistence/jsonb-shape-contract.mjs';

const files = await loadMigrations();
if (files.length !== 16 || files.at(-5)?.name !== '012_garmin_sync_control.sql' || files.at(-4)?.name !== jsonbNormalizationMigration || files.at(-3)?.name !== '014_garmin_wellness.sql' || files.at(-2)?.name !== '015_journal_period_reviews.sql' || files.at(-1)?.name !== '016_autonomic_recovery_sessions.sql') throw new Error('FRESH_MIGRATION_REVISION_REVIEW_REQUIRED');
const quote = s => "'" + s.replaceAll("'", "''") + "'";
const lines = [
  'SET LOCAL ROLE sport_athlete_migrator;',
  'SET LOCAL search_path TO public;',
  "DO $guard$ BEGIN IF current_user<>'sport_athlete_migrator' OR current_database()<>'sport_athlete' THEN RAISE EXCEPTION 'MIGRATION_ROLE_INVALID'; END IF; END $guard$;",
  ledgerDDL + ';'
];
for (const {name,digest,statements} of files) {
  if (!/^\d{3}_[a-z0-9_]+\.sql$/.test(name) || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('INVALID_MIGRATION_NAME');
  const reviewedNormalization = name === jsonbNormalizationMigration;
  if (reviewedNormalization && JSON.stringify(statements) !== JSON.stringify(jsonbNormalizationStatements())) throw new Error('JSONB_MIGRATION_STATEMENT_REVIEW_REQUIRED');
  for (const statement of statements) {
    if (/^\s*\\/m.test(statement) || toPostgresQuery(statement) !== statement ||
        (!reviewedNormalization && !/^(?:CREATE (?:TABLE|(?:UNIQUE )?INDEX)|ALTER TABLE|INSERT INTO)\b/i.test(statement.replace(/^(?:\s*--[^\n]*\n)*/,'').trim()))) {
      throw new Error('FRESH_MIGRATION_STATEMENT_REVIEW_REQUIRED: ' + name);
    }
    lines.push(statement + '\n;');
  }
  lines.push('INSERT INTO schema_migrations(migration_name,sha256) VALUES (' + quote(name) + ',' + quote(digest) + ');');
}
const values = files.map(({name,digest}) => '(' + quote(name) + ',' + quote(digest) + ')').join(',');
lines.push("DO $guard$ BEGIN IF (SELECT count(*) FROM schema_migrations)<>16 OR EXISTS(SELECT 1 FROM (VALUES "+values+") v(name,digest) LEFT JOIN schema_migrations m ON m.migration_name=v.name WHERE m.sha256 IS DISTINCT FROM v.digest) THEN RAISE EXCEPTION 'MIGRATION_LEDGER_MISMATCH'; END IF; END $guard$;");
lines.push('RESET ROLE;', 'SET LOCAL search_path TO public;', "SELECT 'SPORT_DB_MIGRATION_LEDGER=PASS';");
process.stdout.write(lines.join('\n') + '\n');
