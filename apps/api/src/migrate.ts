import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { databasePool } from './db/pool';

async function migrate() {
  if (!databasePool) {
    throw new Error('DATABASE_URL não definida. Configure a conexão no arquivo .env antes de migrar.');
  }

  const migrationsPath = resolve(__dirname, '../../../infra/supabase/migrations');
  const client = await databasePool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const appliedRows = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
    const applied = new Set(appliedRows.rows.map((row) => row.version));
    const files = (await readdir(migrationsPath)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
    let aplicadas = 0;
    for (const file of files) {
      const version = file.replace(/\.sql$/, '');
      if (applied.has(version)) continue;
      const sql = await readFile(resolve(migrationsPath, file), 'utf8');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
      console.log(`Migração ${version} aplicada.`);
      aplicadas += 1;
    }
    await client.query('COMMIT');
    if (!aplicadas) console.log('Todas as migrações já estavam aplicadas.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await databasePool.end();
  }
}

migrate().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  console.error('Não foi possível aplicar a migração:', message, code ? `(${code})` : '');
  if (code === 'ENOTFOUND') {
    console.error('Confira se copiou a URI de Supabase > Connect > Session pooler. O endereço direto exige suporte a IPv6.');
  }
  process.exitCode = 1;
});
