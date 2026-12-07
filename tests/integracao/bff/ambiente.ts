/**
 * Ambiente dos testes de contas (L2B1b): banco REAL local (127.0.0.1), Auth simulado, duas ou mais instâncias do BFF
 * em HTTP real. O relógio só anda aqui: as datas gravadas ficam mais velhas (como em infra/db/testes).
 */
import crypto from 'node:crypto';
import type pg from 'pg';
import { exigirAmbienteSeguro } from '../../../scripts/lib/guarda.ts';
import { iniciar, parar } from '../../../scripts/lib/servidor.ts';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirAdmin, limparPapeisSeLivres, prepararBanco, removerBanco } from '../../../scripts/migrar-ambiente.ts';
import { abrirLogins, conectarAdmin, conectarMigrador } from '../../../infra/db/testes/suporte.ts';
import { iniciarBff, type Servidor } from '../../../apps/bff/src/node/servidor.ts';
import { criarAuthSimulado } from '../../../apps/bff/src/auth-simulado.ts';
import { ehInterna, type AuthPort, type Banco, type FuncaoRpc, type RespostaRpc } from '../../../apps/bff/src/portas.ts';
import * as authSim from '../../simuladores/auth/servidor.ts';
import * as procSim from '../../simuladores/processador/servidor.ts';
import * as storSim from '../../simuladores/storage/servidor.ts';
import { criarArmazenamentoSimulado, criarProcessadorSimulado } from '../../../apps/bff/src/adaptadores-simulados.ts';
import type { ArmazenamentoPort, IaPort, ProcessadorPort } from '../../../apps/bff/src/portas.ts';
import type { OpcoesApp } from '../../../apps/bff/src/app.ts';

export const ORIGEM = 'https://balcao.exemplo.test';
export const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
let seq = 0;
export const uniq = (): string => `${++seq}${crypto.randomBytes(4).toString('hex')}`;
export const novoEmail = (): string => `pessoa-${uniq()}@exemplo.invalid`;
export const novoIp = (): string => `198.51.${100 + (seq % 100)}.${(Math.floor(Math.random() * 250) + 1)}-${uniq()}`;
export const SENHA = 'senha-correta-123456';
export const ERRADA = 'senha-errada-654321';

/** Os testes antigos derrubam o Auth de propósito; o canal aberto (L2B1c) só vale quando o teste liga `canalReal`. */
export const flags = { canalReal: false };
let admGlobal: pg.Client | null = null;

/** Banco do BFF: conexões reais como service_role (o papel do BFF), só pelas RPCs. */
export class PoolBanco implements Banco {
  private livres: pg.Client[];
  private fila: Array<(c: pg.Client) => void> = [];
  constructor(clientes: pg.Client[]) { this.livres = [...clientes]; }
  private pegar(): Promise<pg.Client> {
    const c = this.livres.pop();
    return c ? Promise.resolve(c) : new Promise((ok) => this.fila.push(ok));
  }
  private soltar(c: pg.Client): void {
    const prox = this.fila.shift();
    if (prox) prox(c); else this.livres.push(c);
  }
  async chamar(fn: FuncaoRpc, sessaoHash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown>): Promise<RespostaRpc> {
    if (fn === 'reservar_email' && !flags.canalReal) await admGlobal?.query('DELETE FROM balcao.canal');
    const c = await this.pegar();
    try {
      const r = ehInterna(fn)
        ? await c.query<{ r: RespostaRpc }>(`SELECT api.${fn}($1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctx), JSON.stringify(dados)])
        : await c.query<{ r: RespostaRpc }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessaoHash, JSON.stringify(ctx), JSON.stringify(dados)]);
      return (r.rows[0] as { r: RespostaRpc }).r;
    } finally {
      this.soltar(c);
    }
  }
}

export interface Bff {
  url: string;
  log: Array<Record<string, unknown>>;
  srv: Servidor;
}
export interface Ambiente {
  banco: string;
  adm: pg.Client;
  auth: { url: string; simulador: Awaited<ReturnType<typeof authSim.iniciarSimulador>> };
  env: Record<string, unknown>;
  /** Instância do BFF. `ip` vem do cabeçalho de TESTE x-ip-teste (só nestas instâncias; em produção nunca se confia em cabeçalho). */
  criarBff: (o?: { auth?: AuthPort; banco?: Banco; authTimeoutMs?: number; tempoMinimoMs?: number; env?: Record<string, unknown>; processador?: ProcessadorPort; armazenamento?: ArmazenamentoPort; agora?: () => number; buscaPorMinuto?: number; modeloHtml?: () => Promise<string | null>; ia?: IaPort; facebook?: OpcoesApp['facebook']; numista?: OpcoesApp['numista'] }) => Promise<Bff>;
  /** Storage e processador simulados (L3B1b). */
  storage: { url: string; objetos: () => string[]; porta: ArmazenamentoPort };
  processador: { url: string; porta: ProcessadorPort };
  bancoNovo: () => PoolBanco;
  q: <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, p?: unknown[]) => Promise<T[]>;
  config: (chave: string, valor: number) => Promise<void>;
  /** Avança o relógio: tudo o que foi gravado fica `intervalo` mais velho. */
  envelhecer: (intervalo: string) => Promise<void>;
  modo: (m: Record<string, unknown>) => Promise<void>;
  detalhe: () => Promise<{ porEmail: Record<string, number>; logout: number; token: number; maxSimultaneas: number; recuperacoes: string[] }>;
  emitidos: () => Promise<string[]>;
  caixa: () => Promise<Array<{ para: string; link: string }>>;
  usuarioAuth: (email: string, senha: string, id?: string) => Promise<string>;
  encerrar: () => Promise<void>;
}

/** publicacaoAutomatica: false liga o freio da 0420 (fila de moderação), para os testes escritos sobre a aprovação manual. */
export async function montarAmbiente(o: { publicacaoAutomatica?: boolean } = {}): Promise<Ambiente> {
  exigirAmbienteSeguro();
  const { jaEstavaRodando } = await iniciar(undefined, () => undefined);
  const run = crypto.randomBytes(4).toString('hex');
  const banco = `balcao_teste_${run}b`;
  await prepararBanco(banco);
  const adm = await conectarAdmin(banco);
  admGlobal = adm;
  const m = await conectarMigrador(banco);
  await executar(m);
  await m.end();
  if (o.publicacaoAutomatica === false) await adm.query(`UPDATE balcao.config SET valor = '0' WHERE chave = 'publicacao_automatica'`);
  const logins = await abrirLogins(adm, banco, 'service_role', 80);
  const clientes = [...logins.clientes];
  const simulador = await authSim.iniciarSimulador();
  const stor = await storSim.iniciarSimulador();
  const proc = await procSim.iniciarSimulador();
  const storagePorta = criarArmazenamentoSimulado(stor.url);
  const procPorta = criarProcessadorSimulado(proc.url, { armazenamento: storagePorta });
  const bffs: Servidor[] = [];
  const q = async <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows;
  const env = {
    AMBIENTE: 'teste', SITE_ORIGIN: ORIGEM, LIMITE_HMAC_CHAVE: 'chave-de-teste-ip-0123456789abcdef0123456789ab',
    TICK_HMAC: 'chave-de-teste-tick-0123456789abcdef0123456789',
    MIDIA_HMAC_CHAVE: 'chave-de-teste-midia-0123456789abcdef012345678',
    EMAIL_HMAC_CHAVES: '1:chave-de-teste-email-0123456789abcdef012345678',
    EMAIL_CIFRA_CHAVES: `1:${crypto.randomBytes(32).toString('base64')}`,
    CONTATO_CHAVES: `1:${crypto.randomBytes(32).toString('base64')}`,
    TELEFONE_HMAC_CHAVES: '1:chave-de-teste-telefone-0123456789abcdef0123456'
  };
  let usados = 0;
  const post = (caminho: string, corpo: unknown) => fetch(`${simulador.url}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
  const amb: Ambiente = {
    banco, adm, auth: { url: simulador.url, simulador }, env,
    storage: { url: stor.url, objetos: stor.objetos, porta: storagePorta },
    processador: { url: proc.url, porta: procPorta },
    async criarBff(o = {}) {
      const log: Array<Record<string, unknown>> = [];
      const fatia = o.banco ? [] : clientes.slice(usados, usados + 3);
      if (!o.banco) usados += 3;
      const srv = await iniciarBff({ ...env, ...(o.env ?? {}) }, {
        ipConfiavel: (c) => c.req.header('x-ip-teste') ?? null,
        banco: o.banco ?? new PoolBanco(fatia),
        auth: o.auth ?? criarAuthSimulado(simulador.url, { timeoutMs: o.authTimeoutMs ?? 8000 }),
        log: (e) => log.push(e),
        tempoMinimoMs: o.tempoMinimoMs ?? 0,
        processador: o.processador ?? procPorta,
        armazenamento: o.armazenamento ?? storagePorta,
        ...(o.agora ? { agora: o.agora } : {}),
        ...(o.buscaPorMinuto ? { buscaPorMinuto: o.buscaPorMinuto } : {}),
        ...(o.modeloHtml ? { modeloHtml: o.modeloHtml } : {}),
        ...(o.ia ? { ia: o.ia } : {}),
        ...(o.facebook ? { facebook: o.facebook } : {}),
        ...(o.numista ? { numista: o.numista } : {})
      });
      bffs.push(srv);
      return { url: srv.url, log, srv };
    },
    bancoNovo: () => new PoolBanco(clientes.slice(usados, (usados += 3))),
    q,
    async config(chave, valor) { await adm.query(`UPDATE balcao.config SET valor = to_jsonb($2::int) WHERE chave = $1`, [chave, valor]); },
    async envelhecer(intervalo) {
      await adm.query(`UPDATE balcao.limite_evento SET em = em - $1::interval, concluida_em = concluida_em - $1::interval`, [intervalo]);
      await adm.query(`UPDATE balcao.email_evento SET em = em - $1::interval`, [intervalo]);
      await adm.query(`UPDATE balcao.sessao SET criada_em = criada_em - $1::interval, usada_em = usada_em - $1::interval, reautenticada_em = reautenticada_em - $1::interval, expira_em = expira_em - $1::interval`, [intervalo]);
    },
    async modo(mm) { await post('/__modo', mm); await adm.query('DELETE FROM balcao.canal'); },
    async detalhe() { return (await (await fetch(`${simulador.url}/__detalhe`)).json()) as never; },
    async emitidos() { return ((await (await fetch(`${simulador.url}/__emitidos`)).json()) as { emitidos: string[] }).emitidos; },
    async caixa() { return ((await (await fetch(`${simulador.url}/__caixa`)).json()) as { caixa: Array<{ para: string; link: string }> }).caixa; },
    async usuarioAuth(email, senha, id) { return ((await (await post('/__usuario', { email, senha, ...(id ? { id } : {}) })).json()) as { id: string }).id; },
    async encerrar() {
      await Promise.all(bffs.map((b) => b.encerrar()));
      await simulador.encerrar();
      await stor.encerrar();
      await proc.encerrar();
      await logins.fechar().catch(() => undefined);
      await adm.end().catch(() => undefined);
      const a = abrirAdmin('postgres');
      await a.connect();
      try {
        const bs = (await a.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE $1`, [`balcao\\_teste\\_${run}%`])).rows.map((r) => r.datname);
        for (const b of bs) await removerBanco(b);
      } finally {
        await a.end();
      }
      await limparPapeisSeLivres();
      if (!jaEstavaRodando) await parar(undefined, () => undefined);
    }
  };
  // envio liberado nos testes (o padrão de produção é teto 0)
  await amb.config('email_teto_dia', 100000);
  await amb.config('email_dest_limite', 3);
  return amb;
}

/* ---------------------------------------------------------------- cliente HTTP dos testes */
export interface Resp {
  status: number;
  headers: Headers;
  texto: string;
  json: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}
export interface Opc {
  corpo?: unknown;
  cookie?: string | null;
  csrf?: string;
  origem?: string | null;
  ip?: string;
  cab?: Record<string, string>;
  tipo?: string | null;
}
/** Toda resposta recebida pelos testes (para varrer tokens do Auth). */
export const registro: Resp[] = [];
export async function http(base: string, metodo: string, caminho: string, o: Opc = {}): Promise<Resp> {
  const h = new Headers(o.cab);
  if (metodo !== 'GET' && o.origem !== null) h.set('origin', o.origem ?? ORIGEM);
  h.set('x-ip-teste', o.ip ?? '203.0.113.7');
  if (o.cookie) h.set('cookie', o.cookie);
  if (o.csrf) h.set('x-csrf', o.csrf);
  const texto = o.corpo === undefined ? undefined : JSON.stringify(o.corpo);
  if (texto !== undefined && o.tipo !== null) h.set('content-type', o.tipo ?? 'application/json');
  if (texto === undefined && metodo !== 'GET') h.set('content-length', '0');
  const r = await fetch(`${base}${caminho}`, { method: metodo, headers: h, ...(texto === undefined ? {} : { body: texto }) });
  const t = await r.text();
  const json = ((): Record<string, unknown> => { try { return JSON.parse(t) as Record<string, unknown>; } catch { return {}; } })();
  const res: Resp = { status: r.status, headers: r.headers, texto: t, json };
  registro.push(res);
  return res;
}
export const cookieDe = (r: Resp): string | null => {
  const sc = r.headers.get('set-cookie');
  return sc ? (sc.split(';')[0] ?? null) : null;
};
/** Resposta sem o que é único por requisição (id), para comparar duas respostas. */
export const semId = (r: Resp): { status: number; corpo: unknown; cab: Record<string, string | null> } => {
  const c = JSON.parse(JSON.stringify(r.json)) as Record<string, unknown>;
  delete c.requisicao_id;
  return {
    status: r.status, corpo: c,
    cab: Object.fromEntries(['content-type', 'cache-control', 'set-cookie', 'retry-after', 'x-content-type-options', 'content-security-policy'].map((k) => [k, r.headers.get(k)]))
  };
};

/** Conta completa pelas rotas reais: cadastro → e-mail → confirmar → concluir. Devolve o e-mail e a senha. */
export async function criarConta(a: Ambiente, bff: Bff, nome = 'Pessoa Ficticia'): Promise<{ email: string; senha: string; id: string }> {
  const email = novoEmail();
  const ip = novoIp();
  const cad = await http(bff.url, 'POST', '/api/auth/cadastro', { ip, corpo: { email, nome, uf: 'SP', aceites: { termos: '2026-12-06', privacidade: '2026-12-05' }, maioridade: true } });
  if (cad.status !== 202) throw new Error(`cadastro ${cad.status} ${cad.texto}`);
  const link = (await a.caixa()).filter((m) => m.para === email).pop()?.link ?? '';
  const th = /th=([^&]+)/.exec(link)?.[1] ?? '';
  const conf = await http(bff.url, 'POST', '/api/auth/confirmar', { ip, corpo: { token_hash: th, tipo: 'convite' } });
  if (conf.status !== 200) throw new Error(`confirmar ${conf.status} ${conf.texto}`);
  const ck = cookieDe(conf) as string;
  const fim = await http(bff.url, 'POST', '/api/auth/concluir', { ip, cookie: ck, corpo: { nome, uf: 'SP', senha: SENHA, aceites: { termos: '2026-12-06', privacidade: '2026-12-05' }, maioridade: true } });
  if (fim.status !== 201) throw new Error(`concluir ${fim.status} ${fim.texto}`);
  return { email, senha: SENHA, id: fim.json.conta.id as string };
}
export async function entrar(bff: Bff, email: string, senha = SENHA, ip = novoIp()): Promise<{ r: Resp; cookie: string; csrf: string }> {
  const r = await http(bff.url, 'POST', '/api/auth/login', { ip, corpo: { email, senha } });
  return { r, cookie: cookieDe(r) ?? '', csrf: (r.json.csrf as string | undefined) ?? '' };
}
