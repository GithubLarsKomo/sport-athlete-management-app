import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

export const ledgerDDL = "CREATE TABLE IF NOT EXISTS schema_migrations (migration_name VARCHAR(191) PRIMARY KEY, sha256 CHAR(64) NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)";
export const migrationLock = "SELECT pg_advisory_xact_lock(hashtext('sport-athlete-management-app:migrations'))";

export async function loadMigrations(dir = resolve(process.cwd(), 'migrations', 'postgresql')) {
  const names = (await readdir(dir)).filter(name => /^\d+.*\.sql$/.test(name)).sort();
  return Promise.all(names.map(async name => {
    const sql = await readFile(resolve(dir, name), 'utf8');
    return {
      name,
      digest: createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex'),
      statements: sql.split(/;\s*(?:\r?\n|$)/).map(value => value.trim()).filter(Boolean)
    };
  }));
}
