import { loadConfig } from '../src/config.mjs';
import { createDatabase } from '../src/persistence/db.mjs';
import { ledgerDDL, migrationLock, loadMigrations } from '../src/persistence/migration-source.mjs';

const config = loadConfig();
const db = createDatabase(config);
try {
  await db.query(ledgerDDL);
  const files = await loadMigrations();
  let applied = 0;
  for (const {name, digest, statements} of files) {
    const wasApplied = await db.transaction(async tx => {
      await tx.query(migrationLock);
      const rows = await tx.query('SELECT sha256 FROM schema_migrations WHERE migration_name=?', [name]);
      if (rows[0]) {
        if (rows[0].sha256 !== digest) throw new Error('Migration drift detected for ' + name);
        return false;
      }
      for (const statement of statements) await tx.query(statement);
      await tx.query('INSERT INTO schema_migrations (migration_name, sha256) VALUES (?, ?)', [name, digest]);
      return true;
    });
    if (wasApplied) {
      applied += 1;
      console.log('Applied ' + name);
    }
  }
  console.log('PostgreSQL migrations complete: ' + applied + ' newly applied, ' + files.length + ' known.');
} finally {
  await db.close();
}
