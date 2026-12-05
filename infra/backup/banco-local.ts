/**
 * Banco local NOVO para conferir ou restaurar um dump (plano 12, item 2, e restauração passo 2): só o servidor local registrado
 * (127.0.0.1, scripts/lib), banco `balcao_teste_*` criado agora, migrações DESTE commit. Nunca toca em banco remoto.
 */
import crypto from 'node:crypto';
import { caminhos, type Caminhos } from '../../scripts/lib/caminhos.ts';
import { HOST_LOCAL, USUARIO_ADMIN, lerEstado, lerSenha } from '../../scripts/lib/estado.ts';
import { abrirMigrador, prepararBanco, removerBanco } from '../../scripts/migrar-ambiente.ts';
import { executar } from '../../scripts/migrar-nucleo.ts';
import { ErroBackup, restaurarVerificado, type ConexaoPg, type Retrato } from './dump.ts';

export function adminLocal(banco: string, c: Caminhos = caminhos()): ConexaoPg {
  const e = lerEstado(c);
  if (!e) throw new ErroBackup('SEM_BANCO_LOCAL');
  return { host: HOST_LOCAL, porta: e.porta, usuario: USUARIO_ADMIN, senha: lerSenha(c), banco };
}

/** Cria o banco, aplica as migrações e carrega o dump conferindo tudo. `manter` = false apaga o banco no fim (conferência do executor). */
export async function restaurarEmBancoNovo(dump: Uint8Array, retrato: Retrato | null, o: { manter: boolean; binDir?: string; c?: Caminhos }): Promise<{ banco: string; retrato: Retrato }> {
  const c = o.c ?? caminhos();
  const banco = `balcao_teste_rest${crypto.randomBytes(4).toString('hex')}`;
  await prepararBanco(banco, c);
  let ok = false;
  try {
    const m = abrirMigrador(banco, c);
    await m.connect();
    try {
      await executar(m, { log: () => undefined, caminhos: c });
    } finally {
      await m.end().catch(() => undefined);
    }
    const r = await restaurarVerificado(dump, retrato, { admin: adminLocal(banco, c), binDir: o.binDir });
    ok = true;
    return { banco, retrato: r };
  } finally {
    if (!o.manter || !ok) await removerBanco(banco, c).catch(() => undefined);
  }
}
