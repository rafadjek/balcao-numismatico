/**
 * Cliente das rotas internas do backup no BFF (POST /api/interno/backup/*), com a assinatura do plano 10 (mesmo formato do tick,
 * chave BACKUP_HMAC). Respostas conferidas pelos esquemas do contrato. Fotos só são baixadas da MESMA origem do BFF e do caminho /midia/.
 */
import { BackupConcluido, LinhasDiario, ObjetosBackup, PlanoBackup } from '@balcao/shared/contratos';
import type { z } from 'zod';
import { assinarChamada } from '../../apps/agendador/src/assinatura.ts';
import { ErroBackup } from './dump.ts';

export type Modo = 'completo' | 'diario' | 'limpeza';
export interface Fonte {
  iniciar(modo: Modo): Promise<z.infer<typeof PlanoBackup>>;
  diario(execucaoId: string, cursor?: string): Promise<z.infer<typeof LinhasDiario>>;
  objetos(execucaoId: string, ids: string[]): Promise<z.infer<typeof ObjetosBackup>>;
  concluir(execucaoId: string, hashRemoto: string): Promise<z.infer<typeof BackupConcluido>>;
  baixar(url: string): Promise<Uint8Array>;
}

export interface OpcoesFonte {
  /** Origem do BFF (https://...; http só em 127.0.0.1, para os testes). */
  url: string;
  chave: string;
  agora?: () => number;
  fetch?: typeof fetch;
}

export function origemBff(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ErroBackup('BFF_URL_INVALIDA');
  }
  const local = u.protocol === 'http:' && u.hostname === '127.0.0.1';
  if ((u.protocol !== 'https:' && !local) || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) throw new ErroBackup('BFF_URL_INVALIDA');
  return u;
}

export function criarFonteBff(o: OpcoesFonte): Fonte {
  const base = origemBff(o.url);
  const f = o.fetch ?? fetch;
  const agora = o.agora ?? Date.now;
  async function chamar<T extends z.ZodType>(caminho: string, corpo: unknown, esquema: T): Promise<z.infer<T>> {
    const texto = JSON.stringify(corpo);
    const cab = await assinarChamada({ chave: o.chave, metodo: 'POST', caminho, corpo: texto, agora: agora() });
    let r: Response;
    try {
      r = await f(new URL(caminho, base), { method: 'POST', headers: { 'content-type': 'application/json', ...cab }, body: texto, redirect: 'error' });
    } catch {
      throw new ErroBackup('BFF_INACESSIVEL');
    }
    if (r.status !== 200) {
      let codigo = 'BFF_ERRO';
      try {
        const j = (await r.json()) as { codigo?: unknown };
        if (typeof j.codigo === 'string' && /^[A-Z_]{2,40}$/.test(j.codigo)) codigo = j.codigo;
      } catch { /* sem corpo */ }
      throw new ErroBackup(codigo, String(r.status));
    }
    const v = esquema.safeParse(await r.json());
    if (!v.success) throw new ErroBackup('BFF_RESPOSTA_INVALIDA');
    return v.data;
  }
  return {
    iniciar: (modo) => chamar('/api/interno/backup/iniciar', { modo }, PlanoBackup),
    diario: (execucao_id, cursor) => chamar('/api/interno/backup/diario', cursor ? { execucao_id, cursor } : { execucao_id }, LinhasDiario),
    objetos: (execucao_id, ids) => chamar('/api/interno/backup/objetos', { execucao_id, ids }, ObjetosBackup),
    concluir: (execucao_id, hash_remoto) => chamar('/api/interno/backup/concluir', { execucao_id, hash_remoto }, BackupConcluido),
    async baixar(url) {
      const u = new URL(url);
      if (u.origin !== base.origin || !/^\/midia\/[0-9a-f-]{36}\/1600$/.test(u.pathname)) throw new ErroBackup('URL_FORA_DA_ORIGEM');
      let r: Response;
      try {
        r = await f(u, { redirect: 'error' });
      } catch {
        throw new ErroBackup('FOTO_INACESSIVEL');
      }
      if (r.status !== 200) throw new ErroBackup('FOTO_INACESSIVEL', String(r.status));
      const b = new Uint8Array(await r.arrayBuffer());
      if (b.length === 0 || b.length > 20 * 1024 * 1024) throw new ErroBackup('FOTO_INVALIDA');
      return b;
    },
  };
}
