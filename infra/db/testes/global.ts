import crypto from 'node:crypto';
import type { TestProject } from 'vitest/node';
import { ErroRecusa, exigirAmbienteSeguro } from '../../../scripts/lib/guarda.ts';
import { iniciar, parar } from '../../../scripts/lib/servidor.ts';
import { abrirAdmin, limparPapeisSeLivres, prepararBanco, removerBanco } from '../../../scripts/migrar-ambiente.ts';

/**
 * Antes de tudo: guarda de ambiente (recusa PG*, SUPABASE_*, URLs de banco), banco local iniciado se preciso,
 * um banco NOVO por execução. Depois: remove os bancos desta execução e, se foi este processo que iniciou
 * o servidor, o encerra (pg:parar só nesse caso).
 */
export async function setup(project: TestProject): Promise<() => Promise<void>> {
  try {
    exigirAmbienteSeguro();
  } catch (e) {
    throw new ErroRecusa((e as Error).message);
  }
  const { jaEstavaRodando } = await iniciar(undefined, (m) => console.log(m));
  const run = crypto.randomBytes(4).toString('hex');
  const banco = `balcao_teste_${run}`;
  await prepararBanco(banco);
  project.provide('ctx', { banco, run });

  return async () => {
    const adm = abrirAdmin('postgres');
    await adm.connect();
    let bancos: string[] = [];
    try {
      bancos = (await adm.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE $1`, [`balcao\\_teste\\_${run}%`])).rows.map((r) => r.datname);
    } finally {
      await adm.end();
    }
    for (const b of bancos) await removerBanco(b);
    await limparPapeisSeLivres();
    if (!jaEstavaRodando) {
      const r = await parar(undefined, (m) => console.log(m));
      console.log(r.mensagem);
      if (r.codigo !== 0) throw new Error('o banco local não encerrou por completo.');
    } else {
      console.log('Banco local já estava em execução antes do test:db; foi mantido.');
    }
  };
}
