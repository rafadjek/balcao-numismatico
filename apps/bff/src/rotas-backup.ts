/**
 * Rotas internas do backup (L7, plano 11 e 12): só o executor do backup (GitHub Actions, ambiente `backup`) as chama,
 * com assinatura própria (BACKUP_HMAC, diferente da do tick). Nada aqui devolve dado pessoal: o diário tem só UUID/HMAC
 * e metadados; as fotos saem por link de 60 s (classe `b`) e com o nome HMAC(BACKUP_NOMES_HMAC, id + tamanho), que o executor
 * não sabe calcular (a chave fica só no BFF).
 */
import type { Hono } from 'hono';
import { BackupConcluido, LinhasDiario, ObjetosBackup, PlanoBackup, ROTAS_M1 } from '@balcao/shared/contratos';
import { hmacHex } from './cripto.ts';
import type { Env } from './config.ts';
import { ErroApi } from './erros.ts';
import { verificarAssinatura } from './interno.ts';
import { montarLink } from './midia.ts';
import type { Banco, FuncaoRpc, RespostaRpc } from './portas.ts';
import type { ArmazemNonces, Contexto, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';
import type { z } from 'zod';

export interface DepsBackup {
  banco: Banco;
  agora: () => number;
  nonces: ArmazemNonces | undefined;
  log: (e: Record<string, unknown>) => void;
}

type Obj = Record<string, unknown>;
const rotaDe = (id: string) => {
  const r = ROTAS_M1.find((x) => x.id === id);
  if (!r) throw new Error(`contrato sem rota: ${id}`);
  return r;
};
const INDISPONIVEL = 'Serviço indisponível. Tente mais tarde.';

/** Nome da cópia no destino: não depende de tabela (plano 12.4); restaurar um dump antigo não duplica fotos. */
export const nomeBackupFoto = (chave: string, id: string, tamanho: string): Promise<string> => hmacHex(chave, `foto-backup-v1\n${id}\n${tamanho}`);

export function registrarRotasBackup(app: Hono<{ Bindings: Env; Variables: Variaveis }>, d: DepsBackup): void {
  const cfg = (c: Contexto) => {
    const b = c.get('config').backup;
    if (!b) throw new ErroApi('INDISPONIVEL', INDISPONIVEL);
    return b;
  };
  const entrar = async (c: Contexto, rota: string) => {
    const b = cfg(c);
    await verificarAssinatura(c, b.hmac, d.agora(), d.nonces);
    return { b, corpo: corpoValidado(c, (rotaDe(rota).entrada.corpo as z.ZodType)) as Obj };
  };
  const rpc = async (c: Contexto, fn: FuncaoRpc, dados: Obj): Promise<RespostaRpc> => {
    try {
      return await d.banco.chamar(fn, null, { req_id: c.get('reqId') }, dados);
    } catch {
      d.log({ evento: 'banco_indisponivel', fn });
      throw new ErroApi('INDISPONIVEL', INDISPONIVEL);
    }
  };
  /** Traduz o envelope do banco para os códigos da rota (sem repassar texto do banco). */
  const ok = (r: RespostaRpc): Obj => {
    if (r.status === 200) return r.corpo;
    if (r.status === 400) throw new ErroApi('VALIDACAO', 'Dados inválidos.');
    if (r.status === 404) throw new ErroApi('NAO_ENCONTRADO', 'Execução não encontrada.');
    if (r.status === 409) throw new ErroApi('CONFLITO', 'Execução em andamento ou já encerrada.');
    if (r.status === 429) throw new ErroApi('LIMITE_ATINGIDO', 'Tentativas do dia esgotadas.');
    throw new ErroApi('INDISPONIVEL', INDISPONIVEL); // inclui RESTAURADO (503): nenhum backup depois de restaurar até o CTO liberar
  };

  app.post('/api/interno/backup/iniciar', async (c) => {
    const { corpo } = await entrar(c, 'POST /interno/backup/iniciar');
    const r = ok(await rpc(c, 'backup_iniciar', { modo: corpo.modo }));
    return c.json(PlanoBackup.parse({ execucao_id: r.execucao_id, modo: r.modo, plano: r.plano }));
  });

  app.post('/api/interno/backup/diario', async (c) => {
    const { corpo } = await entrar(c, 'POST /interno/backup/diario');
    const r = ok(await rpc(c, 'backup_diario', corpo));
    return c.json(LinhasDiario.parse({ linhas: r.linhas, proximo_cursor: r.proximo_cursor ?? null }));
  });

  app.post('/api/interno/backup/objetos', async (c) => {
    const { b, corpo } = await entrar(c, 'POST /interno/backup/objetos');
    const r = ok(await rpc(c, 'backup_objetos', corpo));
    const midia = c.get('config').midiaHmac;
    if (!midia) throw new ErroApi('INDISPONIVEL', INDISPONIVEL);
    const origem = c.get('config').siteOrigin;
    const objetos = [];
    for (const it of r.itens as Obj[]) {
      const id = String(it.id);
      const link = await montarLink(midia, id, '1600', 'b', d.agora());
      objetos.push({ id, nome: await nomeBackupFoto(b.nomesHmac, id, '1600'), url: `${origem}${link.url}`, expira_em: link.expiraEm });
    }
    return c.json(ObjetosBackup.parse({ objetos }));
  });

  app.post('/api/interno/backup/concluir', async (c) => {
    const { corpo } = await entrar(c, 'POST /interno/backup/concluir');
    const r = ok(await rpc(c, 'backup_concluir', corpo));
    return c.json(BackupConcluido.parse({ confirmado: r.confirmado === true }));
  });
}
