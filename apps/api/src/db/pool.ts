import dotenv from 'dotenv';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';

dotenv.config({ path: resolve(__dirname, '../../../../.env') });

const certificadoSupabase = process.env.SUPABASE_CA_CERT_PATH
  ? readFileSync(resolve(process.env.SUPABASE_CA_CERT_PATH), 'utf8')
  : process.env.SUPABASE_CA_CERT;

/** Pool compartilhado da API. Sem DATABASE_URL, a aplicação segue no modo de demonstração. */
export const databasePool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      // A CA oficial baixada no painel Supabase é usada para validar o servidor.
      ssl: {
        rejectUnauthorized: true,
        ...(certificadoSupabase ? { ca: certificadoSupabase } : {})
      },
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000
    })
  : null;

export async function verificarConexaoBanco(): Promise<boolean> {
  if (!databasePool) return false;
  await databasePool.query('SELECT 1');
  return true;
}
