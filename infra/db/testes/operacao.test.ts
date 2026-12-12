import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/**
 * L6B1 (0160): outbox, canais (A47), cotas (A46), saúde (F13), retenções (spec 9) e tick interno. Banco real, relógio mexido reescrevendo datas,
 * conexões simultâneas como service_role (o BFF).
 */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const q = async <T extends pg.QueryResultRow = Record<string, any>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows; // eslint-disable-line @typescript-eslint/no-explicit-any
const n = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q<{ n: string }>(sql, p))[0]?.n);
async function rpc(c: pg.Client, fn: string, sessao: string | null, dados: unknown): Promise<Resp> {
  const r = await c.query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
async function rpcI(c: pg.Client, fn: string, dados: unknown): Promise<Resp> {
  const r = await c.query<{ r: Resp }>(`SELECT api.${fn}($1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
const R = (fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> => rpc(bff[0] as pg.Client, fn, sessao, dados);
const RI = (fn: string, dados: unknown = {}, c: pg.Client = bff[0] as pg.Client): Promise<Resp> => rpcI(c, fn, dados);
const tick = (c: pg.Client = bff[0] as pg.Client): Promise<Resp> => rpcI(c, 'tick_interno', { lote: 5 });

interface Conta { id: string; hash: string }
async function mkConta(opc: { reauth?: boolean; papel?: 'admin' | 'moderador' } = {}): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', 'ativa')`, [id, sha(`e-${uniq()}`)]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', ${opc.reauth ? 'now()' : 'NULL'})`, [hash, id]);
  if (opc.papel) await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, $2)`, [id, opc.papel]);
  return { id, hash };
}
let admin: Conta;
let comum: Conta;

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  const l = await abrirLogins(adm, banco, 'service_role', 8);
  bff = l.clientes;
  fecharBff = l.fechar;
  await adm.query(`DELETE FROM balcao.papel`);
  admin = await mkConta({ reauth: true, papel: 'admin' });
  comum = await mkConta({ reauth: true });
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

const ligarCanal = (nome: string): Promise<unknown> => adm.query(`INSERT INTO balcao.canal (nome, ligado, estado) VALUES ($1, true, 'ok') ON CONFLICT (nome) DO UPDATE SET ligado = true, estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL`, [nome]);
const job = async (canal: string, tipo = 'alerta', alvo: string | null = null): Promise<number> => {
  const r = await RI('outbox_enfileirar', { canal, tipo, chave_dedupe: `j-${uniq()}`, ...(alvo ? { alvo_id: alvo } : {}) });
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  return r.corpo.id as number;
};
const jobDe = async (id: number): Promise<Record<string, any>> => (await q(`SELECT * FROM balcao.outbox WHERE id = $1`, [id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
const disponivel = (id: number): Promise<unknown> => adm.query(`UPDATE balcao.outbox SET disponivel_em = now() - interval '1 second' WHERE id = $1`, [id]);
const reservar = async (executor: string, limite = 5, c?: pg.Client): Promise<number[]> => {
  const r = await RI('outbox_reservar', { executor, limite }, c);
  expect(r.status, JSON.stringify(r.corpo)).toBe(200);
  return (r.corpo.itens as { id: number }[]).map((x) => x.id);
};

describe('outbox (plano 11)', () => {
  beforeEach(async () => {
    await adm.query(`UPDATE balcao.outbox SET estado = 'cancelada', encerrada_em = now(), trava_ate = NULL, executor = NULL WHERE estado IN ('pendente','processando')`);
  });

  it('dedupe: a mesma chave não cria outro job', async () => {
    const dados = { canal: 'site', tipo: 'alerta', chave_dedupe: `dd-${uniq()}` };
    const a = await RI('outbox_enfileirar', dados);
    const b = await RI('outbox_enfileirar', dados, bff[1] as pg.Client);
    expect([a.status, a.corpo.duplicada, b.status, b.corpo.duplicada, b.corpo.id]).toEqual([201, false, 200, true, a.corpo.id]);
    expect(await n(`SELECT count(*) AS n FROM balcao.outbox WHERE chave_dedupe = $1`, [dados.chave_dedupe])).toBe(1);
    const sim = await Promise.all(bff.slice(0, 6).map((c) => RI('outbox_enfileirar', { canal: 'site', tipo: 'alerta', chave_dedupe: 'corrida-dedupe' }, c)));
    expect(sim.filter((x) => x.status === 201)).toHaveLength(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.outbox WHERE chave_dedupe = 'corrida-dedupe'`)).toBe(1);
  });

  it('reserva: até 5, com identificação; duas conexões nunca pegam o mesmo job; trava vencida permite retomar', async () => {
    const ids = [] as number[];
    for (let i = 0; i < 8; i++) ids.push(await job('interno', 'teste_reserva'));
    const [a, b] = await Promise.all([reservar('exec-a', 5, bff[1] as pg.Client), reservar('exec-b', 5, bff[2] as pg.Client)]);
    const todos = [...a, ...b].filter((x) => ids.includes(x));
    expect(new Set(todos).size).toBe(todos.length);
    expect(a.length).toBeLessThanOrEqual(5);
    expect(b.length).toBeLessThanOrEqual(5);
    expect(todos.length).toBe(8);
    const meu = a.find((x) => ids.includes(x)) as number;
    expect((await jobDe(meu)).executor).toBe('exec-a');
    expect((await q<{ s: number }>(`SELECT round(extract(epoch FROM trava_ate - now()))::int AS s FROM balcao.outbox WHERE id = $1`, [meu]))[0]!.s).toBeGreaterThanOrEqual(58);
    // quem não reservou não conclui nem falha
    expect((await RI('outbox_concluir', { id: meu, executor: 'exec-z' })).corpo.codigo).toBe('TRAVA_PERDIDA');
    expect((await RI('outbox_falhar', { id: meu, executor: 'exec-z', codigo: 'X' })).status).toBe(409);
    // trava vencida: outro executor retoma (uma tentativa a mais) e o antigo perde o direito
    await adm.query(`UPDATE balcao.outbox SET trava_ate = now() - interval '1 second' WHERE id = $1`, [meu]);
    const novo = await reservar('exec-c');
    expect(novo).toContain(meu);
    expect(await jobDe(meu)).toMatchObject({ executor: 'exec-c', tentativas: 1 });
    expect((await RI('outbox_concluir', { id: meu, executor: 'exec-a' })).status).toBe(409);
    expect((await RI('outbox_concluir', { id: meu, executor: 'exec-c' })).status).toBe(200);
    expect((await RI('outbox_concluir', { id: meu, executor: 'exec-c' })).corpo.ja).toBe(true);
    expect((await jobDe(meu)).estado).toBe('concluida');
  });

  it('3 tentativas de canal (esperas de 1 e 5 min, com variação); depois "falhou"', async () => {
    await ligarCanal('whatsapp');
    await adm.query(`UPDATE balcao.canal SET erro_codigo = NULL WHERE nome = 'whatsapp'`);
    const id = await job('whatsapp');
    const espera = async (): Promise<number> => (await q<{ s: number }>(`SELECT extract(epoch FROM disponivel_em - now())::float AS s FROM balcao.outbox WHERE id = $1`, [id]))[0]!.s;
    expect(await reservar('w1')).toContain(id);
    expect((await RI('outbox_falhar', { id, executor: 'w1', codigo: 'ENVIO_FALHOU' })).corpo).toMatchObject({ estado: 'pendente', tentativas: 1 });
    const e1 = await espera();
    expect(e1).toBeGreaterThan(55); expect(e1).toBeLessThan(75);
    expect(await reservar('w1')).not.toContain(id);   // ainda dentro da espera
    await disponivel(id);
    expect(await reservar('w2')).toContain(id);
    expect((await RI('outbox_falhar', { id, executor: 'w2', codigo: 'ENVIO_FALHOU' })).corpo).toMatchObject({ estado: 'pendente', tentativas: 2 });
    const e2 = await espera();
    expect(e2).toBeGreaterThan(295); expect(e2).toBeLessThan(365);
    await disponivel(id);
    expect(await reservar('w3')).toContain(id);
    expect((await RI('outbox_falhar', { id, executor: 'w3', codigo: 'ENVIO_FALHOU' })).corpo).toMatchObject({ estado: 'falhou', tentativas: 3 });
    await disponivel(id);
    expect(await reservar('w4')).not.toContain(id);
    expect((await jobDe(id)).encerrada_em).not.toBeNull();
  });

  it('resultado incerto nunca se repete; job interno repete com espera crescente e nunca vira "falhou"', async () => {
    await ligarCanal('whatsapp');
    const inc = await job('whatsapp');
    await reservar('i1');
    expect((await RI('outbox_falhar', { id: inc, executor: 'i1', codigo: 'CONEXAO_CAIU', incerta: true })).corpo.estado).toBe('incerta');
    await disponivel(inc);
    expect(await reservar('i2')).not.toContain(inc);
    const interno = await job('interno', 'apagar_algo');
    const esperas: number[] = [];
    for (let i = 0; i < 6; i++) {
      await disponivel(interno);
      expect(await reservar(`in${i}`)).toContain(interno);
      await RI('outbox_falhar', { id: interno, executor: `in${i}`, codigo: 'FALHA' });
      esperas.push((await q<{ s: number }>(`SELECT extract(epoch FROM disponivel_em - now())::float AS s FROM balcao.outbox WHERE id = $1`, [interno]))[0]!.s);
    }
    expect(await jobDe(interno)).toMatchObject({ estado: 'pendente', tentativas: 6 });
    for (let i = 1; i < esperas.length; i++) expect(esperas[i]!).toBeGreaterThan(esperas[i - 1]!);
    expect(esperas[5]!).toBeLessThanOrEqual(3600);
  });

  it('5 falhas seguidas deixam o canal "degradado" e a fila dele pausa; checagem boa reabre; sucesso zera a contagem', async () => {
    await ligarCanal('facebook');
    await adm.query(`UPDATE balcao.canal SET erro_codigo = NULL WHERE nome = 'facebook'`);
    const ids: number[] = [];
    for (let i = 0; i < 7; i++) ids.push(await job('facebook'));
    for (let i = 0; i < 4; i++) {
      expect(await reservar(`f${i}`, 1)).toHaveLength(1);
      const j = Number((await q<{ id: number }>(`SELECT id FROM balcao.outbox WHERE executor = $1`, [`f${i}`]))[0]!.id);
      await RI('outbox_falhar', { id: j, executor: `f${i}`, codigo: 'GRAPH_ERRO' });
    }
    expect((await q(`SELECT estado, falhas FROM balcao.canal WHERE nome = 'facebook'`))[0]).toEqual({ estado: 'ok', falhas: 4 });
    // um sucesso zera: as próximas 4 falhas não degradam
    const [ok1] = await reservar('fok', 1);
    await RI('outbox_concluir', { id: ok1, executor: 'fok' });
    expect((await q<{ falhas: number }>(`SELECT falhas FROM balcao.canal WHERE nome = 'facebook'`))[0]!.falhas).toBe(0);
    await adm.query(`UPDATE balcao.outbox SET disponivel_em = now() - interval '1 second' WHERE canal = 'facebook' AND estado = 'pendente'`);
    for (let i = 0; i < 5; i++) {
      const [j] = await reservar(`g${i}`, 1);
      expect(j).toBeDefined();
      await RI('outbox_falhar', { id: j as number, executor: `g${i}`, codigo: 'GRAPH_ERRO' });
    }
    const c = (await q(`SELECT estado, falhas, erro_codigo, extract(epoch FROM aberto_ate - now())::int AS s FROM balcao.canal WHERE nome = 'facebook'`))[0]!;
    expect([c.estado, c.falhas, c.erro_codigo]).toEqual(['degradado', 5, 'GRAPH_ERRO']);
    expect(c.s).toBeGreaterThan(14 * 60); expect(c.s).toBeLessThanOrEqual(15 * 60);
    // fila do canal pausada: nada sai, mesmo disponível
    await adm.query(`UPDATE balcao.outbox SET disponivel_em = now() - interval '1 second' WHERE canal = 'facebook' AND estado = 'pendente'`);
    expect(await reservar('pausa')).toHaveLength(0);
    expect((await RI('canal_checagem', { nome: 'facebook', ok: false, codigo: 'AINDA_FORA' })).corpo.estado).toBe('degradado');
    expect(await reservar('pausa')).toHaveLength(0);
    // retomada: checagem boa reabre
    expect((await RI('canal_checagem', { nome: 'facebook', ok: true })).corpo.estado).toBe('ok');
    expect((await reservar('volta')).length).toBeGreaterThan(0);
    expect(await n(`SELECT falhas AS n FROM balcao.canal WHERE nome = 'facebook'`)).toBe(0);
  });

  it('canal desligado não entrega job; cancelar na exclusão tira os pendentes do dono; negativos de validação', async () => {
    const id = await job('ia');
    await disponivel(id);
    expect(await reservar('x')).not.toContain(id);   // 'ia' nasce desligada
    expect((await RI('outbox_reservar', { executor: 'x', limite: 6 })).status).toBe(400);
    expect((await RI('outbox_reservar', { executor: '', limite: 1 })).status).toBe(400);
    expect((await RI('outbox_reservar', { limite: 1 })).status).toBe(400);
    expect((await RI('outbox_enfileirar', { canal: 'Whats', tipo: 'a1', chave_dedupe: 'abc' })).status).toBe(400);
    expect((await RI('outbox_enfileirar', { canal: 'site', tipo: 'alerta', chave_dedupe: 'ab' })).status).toBe(400);
    expect((await RI('outbox_enfileirar', { canal: 'site', tipo: 'alerta', chave_dedupe: 'abcd', extra: 1 })).status).toBe(400);
    expect((await RI('outbox_enfileirar', { canal: 'site', tipo: 'alerta', chave_dedupe: 'abcd', alvo_id: 'nao-e-uuid' })).status).toBe(400);
    expect((await RI('outbox_falhar', { id: 1, executor: 'x', codigo: 'minusculo' })).status).toBe(400);
    expect((await RI('outbox_concluir', { id: 0, executor: 'x' })).status).toBe(400);
    expect((await RI('outbox_concluir', { id: 999999, executor: 'x' })).status).toBe(404);
    const r = await bff[0]!.query(`SELECT api.outbox_reservar('{}'::jsonb, '{"executor":"x"}'::jsonb) AS r`);
    expect((r.rows[0] as { r: Resp }).r.status).toBe(400);   // ctx sem req_id
    const dono = await mkConta();
    const j1 = await job('site', 'alerta', dono.id);
    const j2 = await job('interno', 'apagar_auth', dono.id);
    await adm.query(`SELECT interno.outbox_cancelar_dono($1)`, [dono.id]);
    expect((await jobDe(j1)).estado).toBe('cancelada');
    expect((await jobDe(j2)).estado).toBe('pendente');   // a exclusão em si nunca é cancelada
  });
});

describe('canais e saúde (A47, F13)', () => {
  it('WhatsApp, IA e Facebook nascem desligados e "aguardando credencial"; a saúde mostra isso só ao admin', async () => {
    await adm.query(`UPDATE balcao.canal SET ligado = false, estado = 'desligado', erro_codigo = 'AGUARDANDO_CREDENCIAL', falhas = 0 WHERE nome IN ('whatsapp','ia','facebook')`);
    const s = await R('admin_saude', admin.hash);
    expect(s.status).toBe(200);
    for (const nome of ['whatsapp', 'ia', 'facebook']) {
      const c = s.corpo.canais.find((x: { nome: string }) => x.nome === nome);
      expect(c).toMatchObject({ ligado: false, estado: 'aguardando_credencial' });
    }
    expect(s.corpo.cotas.map((x: { recurso: string }) => x.recurso)).toEqual(['arquivos', 'banco', 'ia', 'trafego']);
    expect(s.corpo.backup.estado).toBe('sem_dado');
    expect(Object.keys(s.corpo).sort()).toEqual(['backup', 'cadastro_fechado', 'canais', 'cotas', 'exclusoes', 'fila', 'ia', 'prazos', 'restaurado']);
    expect(s.corpo.ia).toEqual({ chamadas_hoje: 0, teto_dia: 200 });   // 0242: contador da IA do dia contra o teto global
    expect(JSON.stringify(s.corpo)).not.toMatch(/token|senha|segredo|chave_api/i);
    expect((await R('admin_saude', comum.hash)).status).toBe(403);
    expect((await R('admin_saude', null)).status).toBe(401);
    expect((await R('admin_saude', admin.hash, { x: 1 })).status).toBe(400);
  });

  it('liga/desliga só admin, com reautenticação, versão e auditoria; sem credencial não liga; ligar nunca vira "ok" sozinho', async () => {
    const v0 = (await q<{ versao: number }>(`SELECT versao FROM balcao.canal WHERE nome = 'whatsapp'`))[0]!.versao;
    const sem = await R('canal_definir', admin.hash, { nome: 'whatsapp', ligado: true, versao: v0 });
    expect([sem.status, sem.corpo.codigo]).toEqual([409, 'CANAL_SEM_CREDENCIAL']);
    expect((await R('canal_definir', comum.hash, { nome: 'whatsapp', ligado: false, versao: v0 })).status).toBe(403);
    expect((await R('canal_definir', null, { nome: 'whatsapp', ligado: false, versao: v0 })).status).toBe(401);
    const semReaut = await mkConta({ papel: 'admin' });
    expect((await R('canal_definir', semReaut.hash, { nome: 'whatsapp', ligado: false, versao: v0 })).corpo.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    expect((await R('canal_definir', admin.hash, { nome: 'nao_existe', ligado: false, versao: 1 })).status).toBe(404);
    expect((await R('canal_definir', admin.hash, { nome: 'whatsapp', ligado: 'sim', versao: v0 })).status).toBe(400);
    expect((await R('canal_definir', admin.hash, { nome: 'whatsapp', ligado: true, versao: v0, extra: 1 })).status).toBe(400);
    // credencial confirmada (fora do banco): agora liga
    await adm.query(`UPDATE balcao.canal SET erro_codigo = NULL WHERE nome = 'whatsapp'`);
    const lig = await R('canal_definir', admin.hash, { nome: 'whatsapp', ligado: true, versao: v0 });
    expect(lig.status).toBe(200);
    expect(lig.corpo).toMatchObject({ ligado: true, estado: 'degradado', versao: v0 + 1 });
    expect((await RI('outbox_reservar', { executor: 'q' })).status).toBe(200);
    expect((await R('canal_definir', admin.hash, { nome: 'whatsapp', ligado: false, versao: v0 })).corpo.codigo).toBe('VERSAO_ALTERADA');
    expect((await RI('canal_checagem', { nome: 'whatsapp', ok: true })).corpo.estado).toBe('ok');
    const des = await R('canal_definir', admin.hash, { nome: 'whatsapp', ligado: false, versao: v0 + 1 });
    expect(des.corpo).toMatchObject({ ligado: false, estado: 'desligado', versao: v0 + 2 });
    expect((await RI('canal_checagem', { nome: 'whatsapp', ok: true })).corpo.estado).toBe('desligado');   // desligado não "melhora" sozinho
    const aud = await q(`SELECT acao, ator_id, ator_tipo FROM balcao.auditoria WHERE acao IN ('canal.ligar','canal.desligar') AND ator_id = $1 ORDER BY em`, [admin.id]);
    expect(aud.map((x) => x.acao)).toEqual(['canal.ligar', 'canal.desligar']);
    expect(aud.every((x) => x.ator_tipo === 'admin')).toBe(true);
    expect((await RI('canal_checagem', { nome: 'whatsapp', ok: true, codigo: 'minusculo' })).status).toBe(400);
    expect((await RI('canal_checagem', { nome: 'nada', ok: true })).status).toBe(404);
  });
});

describe('cotas (A46)', () => {
  const medir = (recurso: string, usado: number, teto: number, extra: Record<string, unknown> = {}): Promise<Resp> => RI('cota_medir', { recurso, usado, teto, fonte: 'teste', ...extra });
  it('"sem dado" nunca vira "ok"; 80% avisa; 95% bloqueia novos uploads/anúncios com resposta 200 (nunca 500)', async () => {
    await adm.query(`UPDATE balcao.cota SET usado = 0, reservado = 0, teto = 0, medido_em = NULL, fonte = NULL`);
    const s0 = (await R('admin_saude', admin.hash)).corpo.cotas;
    expect(s0.every((c: { estado: string; percentual: unknown }) => c.estado === 'sem_dado' && c.percentual === null)).toBe(true);
    expect((await RI('cota_verificar')).corpo).toEqual({ bloqueia: false, banco: 'sem_dado', arquivos: 'sem_dado' });
    expect((await medir('banco', 79, 100)).corpo.estado).toBe('ok');
    expect((await medir('banco', 80, 100)).corpo.estado).toBe('aviso');
    expect((await medir('banco', 94, 100)).corpo.estado).toBe('aviso');
    expect((await RI('cota_verificar')).corpo.bloqueia).toBe(false);
    expect((await medir('banco', 95, 100)).corpo.estado).toBe('bloqueio');
    expect((await RI('cota_verificar')).corpo).toMatchObject({ bloqueia: true, banco: 'bloqueio' });
    expect((await medir('banco', 90, 100, { reservado: 5 })).corpo.estado).toBe('bloqueio');   // reservado conta
    expect((await medir('banco', 10, 100)).corpo.estado).toBe('ok');
    expect((await medir('arquivos', 96, 100)).corpo.estado).toBe('bloqueio');
    expect((await RI('cota_verificar')).corpo.bloqueia).toBe(true);
    const s = (await R('admin_saude', admin.hash)).corpo.cotas;
    expect(s.find((c: { recurso: string }) => c.recurso === 'arquivos')).toMatchObject({ estado: 'bloqueio', percentual: 96 });
    expect(s.find((c: { recurso: string }) => c.recurso === 'trafego')).toMatchObject({ estado: 'sem_dado', percentual: null });
    // medida velha ou teto zero = sem dado, não "ok"
    await adm.query(`UPDATE balcao.cota SET medido_em = now() - interval '49 hours' WHERE recurso = 'arquivos'`);
    expect((await R('admin_saude', admin.hash)).corpo.cotas.find((c: { recurso: string }) => c.recurso === 'arquivos').estado).toBe('sem_dado');
    expect((await RI('cota_verificar')).corpo.bloqueia).toBe(false);
    await adm.query(`UPDATE balcao.cota SET teto = 0 WHERE recurso = 'banco'`);
    expect(await q(`SELECT interno.cota_estado('banco') AS e`)).toEqual([{ e: 'sem_dado' }]);
  });

  it('negativos: recurso fora da lista, números inválidos, campo extra; nenhum caminho de upgrade automático existe', async () => {
    expect((await medir('disco', 1, 10)).status).toBe(400);
    expect((await medir('banco', -1, 10)).status).toBe(400);
    expect((await medir('banco', 1, 0)).status).toBe(400);
    expect((await medir('banco', 1.5, 10)).status).toBe(400);
    expect((await medir('banco', 1, 10, { extra: 1 })).status).toBe(400);
    expect((await medir('banco', 1, 10, { fonte: '' })).status).toBe(400);
    await expect(adm.query(`UPDATE balcao.cota SET usado = -1 WHERE recurso = 'banco'`)).rejects.toThrow();
    expect(await n(`SELECT count(*) AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname IN ('api','interno') AND p.proname ~* '(upgrade|plano_pago|comprar)'`)).toBe(0);
    expect((await comoPapel(adm, 'anon', `SELECT api.cota_medir('{}'::jsonb, '{}'::jsonb)`)).ok).toBe(false);
  });
});

describe('retenções e acesso (spec 9)', () => {
  const nasce = (tabela: string, col: string, intervalo: string): string => `now() - interval '${intervalo}' ${col === 'expira_em' ? '' : ''}`;
  void nasce;
  it('cada regra apaga exatamente no prazo (relógio: 2 s além e 2 s aquém) e só pelo tick', async () => {
    const dono = await mkConta();
    const dia = (intervalo: string, delta: number): string => `now() - interval '${intervalo}' ${delta > 0 ? '-' : '+'} interval '${Math.abs(delta)} seconds'`;
    const ins = async (sql: string): Promise<void> => { await adm.query(sql); };
    const marca = `ret-${uniq()}`;
    // revelacao_contato: 6 meses
    for (const d of [2, -2]) await ins(`INSERT INTO balcao.revelacao_contato (conta_id, anuncio_id, em, resultado) VALUES ('${dono.id}', '${crypto.randomUUID()}', ${dia('6 months', d)}, 'negada_conta')`);
    // notificação: 90 dias
    for (const [i, d] of [2, -2].entries()) await ins(`INSERT INTO balcao.notificacao (conta_id, tipo, criada_em, chave_dedupe) VALUES ('${dono.id}', 'ret_teste', ${dia('90 days', d)}, '${marca}-n${i}')`);
    // sessões vencidas (a conta de teste fica de fora)
    for (const [i, d] of [2, -2].entries()) {
      const c = await mkConta();
      await ins(`UPDATE balcao.sessao SET expira_em = now() ${d > 0 ? '-' : '+'} interval '2 seconds' WHERE conta_id = '${c.id}'`);
      await ins(`UPDATE balcao.conta SET nome = 'Sessao ${marca}-${i}' WHERE id = '${c.id}'`);
    }
    // limite_evento
    for (const d of [2, -2]) await ins(`INSERT INTO balcao.limite_evento (grupo, acao, chave_hmac, em, estado) VALUES (gen_random_uuid(), 'login_ip', '${sha(marca)}', ${dia('2 days', d)}, 'registrada')`);
    // idempotência
    for (const d of [2, -2]) await ins(`INSERT INTO balcao.idempotencia (conta_id, rota, chave, corpo_hash, resposta, expira_em) VALUES ('${dono.id}', 'ret', gen_random_uuid(), '${sha('x')}', '{}', now() ${d > 0 ? '-' : '+'} interval '2 seconds')`);
    // exportação: 24 h (o conteúdo some; a linha fica até o dia passar)
    const exp = await mkConta({ reauth: true });
    const tk = (await R('exportacao_criar', exp.hash)).corpo.token as string;
    await adm.query(`UPDATE balcao.exportacao SET expira_em = now() + interval '2 seconds' WHERE conta_id = $1`, [exp.id]);
    // cadastro pendente
    for (const [i, d] of [2, -2].entries()) await ins(`INSERT INTO balcao.cadastro_pendente (estado, expira_em, criado_em) VALUES ('limpo', now() ${d > 0 ? '-' : '+'} interval '2 seconds', now() - interval '8 days') /* ${i} */`);
    // segurança: 30 dias
    for (const d of [2, -2]) await ins(`INSERT INTO balcao.evento_seguranca (ator_id, acao, resultado, em) VALUES ('${dono.id}', 'ret_teste', 'negado', ${dia('30 days', d)})`);
    // diário de supressões: 37 dias depois de conferido; "sair" e não conferida ficam
    const sup = async (tipo: string, exportado: boolean, d: number): Promise<void> => ins(`INSERT INTO balcao.supressao (tipo, referencia, efeito, em, exportado_em) VALUES ('${tipo}', '${crypto.randomUUID()}', 'ret_teste', ${dia('37 days', d)}, ${exportado ? 'now()' : 'NULL'})`);
    await sup('foto', true, 2); await sup('foto', true, -2); await sup('foto', false, 2); await sup('sair', true, 2);
    // outbox
    const ob = async (estado: string, dias: number, d: number): Promise<void> => ins(`INSERT INTO balcao.outbox (canal, tipo, chave_dedupe, estado, encerrada_em) VALUES ('site', 'ret_teste', '${marca}-${estado}-${dias}-${d}', '${estado}', ${dia(`${dias} days`, d)})`);
    for (const d of [2, -2]) { await ob('concluida', 7, d); await ob('cancelada', 7, d); await ob('falhou', 30, d); await ob('incerta', 30, d); }
    await ins(`INSERT INTO balcao.outbox (canal, tipo, chave_dedupe, estado) VALUES ('interno', 'apagar_auth', '${marca}-pend', 'pendente')`);
    await adm.query(`UPDATE balcao.outbox SET criada_em = now() - interval '400 days' WHERE chave_dedupe = '${marca}-pend'`);
    // 0190: motivo do pedido de dado de contato, 12 meses
    for (const d of [2, -2]) await ins(`INSERT INTO balcao.pedido_dado_contato (auditoria_id, moderador_id, motivo, em) VALUES (gen_random_uuid(), '${dono.id}', 'Motivo ${marca}', ${dia('12 months', d)})`);
    // auditoria: só depois do reter_ate (o gatilho existente continua mandando)
    await ins(`INSERT INTO balcao.auditoria (ator_tipo, acao, alvo_tipo, reter_ate) VALUES ('sistema', 'ret_teste', 'conta', now() - interval '2 seconds'), ('sistema', 'ret_teste', 'conta', now() + interval '2 seconds')`);
    await expect(adm.query(`DELETE FROM balcao.auditoria WHERE acao = 'ret_teste' AND reter_ate > now()`)).rejects.toThrow();

    const antes = async (sql: string): Promise<number> => n(sql);
    const c0 = { rev: await antes(`SELECT count(*) AS n FROM balcao.revelacao_contato WHERE conta_id = '${dono.id}'`), aud: await antes(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'ret_teste'`) };
    expect(c0).toEqual({ rev: 2, aud: 2 });
    const t = await tick();
    expect(t.status).toBe(200);
    expect(t.corpo.erros).toEqual([]);
    expect(await n(`SELECT count(*) AS n FROM balcao.revelacao_contato WHERE conta_id = $1`, [dono.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.notificacao WHERE chave_dedupe LIKE $1`, [`${marca}-n%`])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.notificacao WHERE chave_dedupe = $1`, [`${marca}-n1`])).toBe(1);   // a de 90 dias menos 2 s fica
    expect(await n(`SELECT count(*) AS n FROM balcao.sessao s JOIN balcao.conta c ON c.id = s.conta_id WHERE c.nome LIKE $1`, [`Sessao ${marca}%`])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.limite_evento WHERE chave_hmac = $1`, [sha(marca)])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.idempotencia WHERE rota = 'ret'`)).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.cadastro_pendente WHERE estado = 'limpo'`)).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'ret_teste'`)).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE efeito = 'ret_teste'`)).toBe(3);
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE efeito = 'ret_teste' AND tipo = 'sair'`)).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.outbox WHERE chave_dedupe LIKE $1 AND chave_dedupe NOT LIKE '%pend'`, [`${marca}%`])).toBe(4);
    expect(await n(`SELECT count(*) AS n FROM balcao.outbox WHERE chave_dedupe = $1`, [`${marca}-pend`])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.pedido_dado_contato WHERE motivo = $1`, [`Motivo ${marca}`])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'ret_teste'`)).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'ret_teste' AND reter_ate > now()`)).toBe(1);
    // exportação: depois do prazo de 24 h o conteúdo some e o link não abre; a linha fica (garante "uma por dia")
    await new Promise((r) => setTimeout(r, 2200));
    await tick();
    expect(await n(`SELECT count(*) AS n FROM balcao.exportacao WHERE conta_id = $1 AND dados IS NULL`, [exp.id])).toBe(1);
    expect((await R('exportacao_ler', exp.hash, { token: tk })).status).toBe(404);
    expect((await R('exportacao_criar', exp.hash)).status).toBe(429);
    await adm.query(`UPDATE balcao.exportacao SET dia = dia - 2 WHERE conta_id = $1`, [exp.id]);
    await tick();
    expect(await n(`SELECT count(*) AS n FROM balcao.exportacao WHERE conta_id = $1`, [exp.id])).toBe(0);
    // tudo idempotente: repetir não apaga mais nada
    const t2 = await tick();
    expect(Object.values(t2.corpo.retencao as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('0230: anúncio removido sai em 90 dias (só o conteúdo, se tem histórico; espera caso aberto) e a moderação em 12 meses', async () => {
    const dono = await mkConta({ reauth: true });
    const mod = await mkConta();
    const dia = (intervalo: string, delta: number): string => `now() - interval '${intervalo}' ${delta > 0 ? '-' : '+'} interval '${Math.abs(delta)} seconds'`;
    const anuncio = async (titulo: string, removido: string): Promise<string> => {
      const id = crypto.randomUUID();
      await adm.query(`INSERT INTO balcao.anuncio (id, dono_id, estado, tipo, categoria, titulo, descricao, removido_em, removido_por_tipo)
                       VALUES ($1, $2, 'removido', 'moeda', 'peca_avulsa', $3, 'Descricao de teste', ${removido}, 'dono')`, [id, dono.id, titulo]);
      await adm.query(`INSERT INTO balcao.foto (dono_id, anuncio_id, papel, ordem, estado, bytes, largura, altura, sha256)
                       VALUES ($1, $2, 'anverso', 0, 'vinculada', 10, 10, 10, $3)`, [dono.id, id, sha(`f-${id}`)]);
      return id;
    };
    const decisao = async (alvoTipo: string, alvo: string, em: string): Promise<string> =>
      (await q<{ id: string }>(`INSERT INTO balcao.decisao (alvo_tipo, alvo_id, afetado_id, moderador_id, acao, alvo_versao, em)
                                VALUES ($1, $2, $3, $4, $5, 1, ${em}) RETURNING id`, [alvoTipo, alvo, dono.id, mod.id, alvoTipo === 'conta' ? 'suspender' : 'remover']))[0]!.id;
    const semHist = await anuncio('Sem historico velho', dia('90 days', 2));
    const novo = await anuncio('Removido recente', dia('90 days', -2));
    const comHist = await anuncio('Com historico velho', dia('90 days', 2));
    await decisao('anuncio', comHist, `now() - interval '40 days'`);   // fora do prazo de contestação (30 dias)
    // decisão de remover ainda contestável (10 dias): a limpeza espera
    const contestavel = await anuncio('Ainda contestavel', dia('90 days', 2));
    await decisao('anuncio', contestavel, `now() - interval '10 days'`);
    // casca vazia (conteúdo já limpo) que não tem mais histórico: a linha sai
    const casca = crypto.randomUUID();
    await adm.query(`INSERT INTO balcao.anuncio (id, dono_id, estado, tipo, categoria, removido_em, removido_por_tipo, conteudo_apagado_em)
                     VALUES ($1, $2, 'removido', 'moeda', 'peca_avulsa', ${dia('90 days', 2)}, 'dono', now() - interval '1 day')`, [casca, dono.id]);
    const caso = await anuncio('Com denuncia aberta', dia('90 days', 2));
    await adm.query(`INSERT INTO balcao.denuncia (denunciante_id, alvo_tipo, alvo_id, motivo) VALUES ($1, 'anuncio', $2, 'outro')`, [mod.id, caso]);
    // os outros testes deste arquivo não deixam anúncio; o ativo de outro dono nunca entra
    const ativo = crypto.randomUUID();
    await adm.query(`INSERT INTO balcao.anuncio (id, dono_id, estado, tipo, categoria, titulo, descricao) VALUES ($1, $2, 'ativo', 'moeda', 'peca_avulsa', 'Ativo', 'Ativo')`, [ativo, dono.id]);

    // moderação: denúncias encerradas há 12 meses ± 2 s e uma aberta antiga
    const den = async (estado: string, em: string, encerrada: string | null): Promise<string> =>
      (await q<{ id: string }>(`INSERT INTO balcao.denuncia (denunciante_id, alvo_tipo, alvo_id, motivo, estado, em, encerrada_em) VALUES ($1, 'anuncio', gen_random_uuid(), 'outro', $2, ${em}, ${encerrada ?? 'NULL'}) RETURNING id`, [mod.id, estado]))[0]!.id;
    const denVelha = await den('improcedente', `now() - interval '2 years'`, dia('12 months', 2));
    const denRecente = await den('procedente', `now() - interval '2 years'`, dia('12 months', -2));
    const denAberta = await den('aberta', `now() - interval '2 years'`, null);
    // decisões: substituída por outra (sai), última de alvo que não existe mais (sai), última de anúncio com conteúdo (fica), recente (fica)
    const alvoX = crypto.randomUUID();
    const dSubst = await decisao('anuncio', alvoX, dia('12 months', 2));
    const dAtual = await decisao('anuncio', alvoX, 'now()');
    const dSumiu = await decisao('anuncio', crypto.randomUUID(), dia('12 months', 2));
    const dVive = await decisao('anuncio', ativo, dia('12 months', 2));
    const dRecente = await decisao('anuncio', crypto.randomUUID(), dia('12 months', -2));
    // contestação: decidida há 12 meses + 2 s (sai com a decisão dela) e decidida há pouco (as duas ficam)
    const contest = async (alvo: string, decidida: string): Promise<{ d: string; c: string }> => {
      const d = await decisao('anuncio', alvo, `now() - interval '2 years'`);
      const c = (await q<{ id: string }>(`INSERT INTO balcao.contestacao (decisao_id, autor_id, estado, criada_em, prazo_ate, revisor_id, decidida_em)
                                          VALUES ($1, $2, 'improcedente', now() - interval '2 years', now() - interval '2 years', $3, ${decidida}) RETURNING id`, [d, dono.id, mod.id]))[0]!.id;
      return { d, c };
    };
    const cVelha = await contest(crypto.randomUUID(), dia('12 months', 2));
    const cRecente = await contest(crypto.randomUUID(), dia('12 months', -2));
    // sanção encerrada há 12 meses + 2 s sai; a decisão dela (última sobre conta ativa) fica
    const dSanc = await decisao('conta', dono.id, `now() - interval '2 years'`);
    const sVelha = (await q<{ id: string }>(`INSERT INTO balcao.sancao (conta_id, tipo, motivo, inicio, fim, decisao_id, encerrada_em, encerrada_motivo)
                                             VALUES ($1, 'suspensao', 'Teste', now() - interval '2 years', ${dia('12 months', 2)}, $2, ${dia('12 months', 2)}, 'prazo') RETURNING id`, [dono.id, dSanc]))[0]!.id;

    const t = await tick();
    expect(t.status).toBe(200);
    expect(t.corpo.erros).toEqual([]);
    const ret = t.corpo.retencao as Record<string, number>;
    expect({ l: ret.anuncio_linha, c: ret.anuncio_conteudo, f: ret.anuncio_falha }).toEqual({ l: 2, c: 1, f: 0 });

    const est = async (id: string): Promise<{ titulo: string | null; apagado: boolean } | undefined> =>
      (await q<{ titulo: string | null; apagado: boolean }>(`SELECT titulo, conteudo_apagado_em IS NOT NULL AS apagado FROM balcao.anuncio WHERE id = $1`, [id]))[0];
    expect(await est(semHist)).toBeUndefined();
    expect(await est(novo)).toEqual({ titulo: 'Removido recente', apagado: false });
    expect(await est(comHist)).toEqual({ titulo: null, apagado: true });
    expect(await est(caso)).toEqual({ titulo: 'Com denuncia aberta', apagado: false });
    expect(await est(contestavel)).toEqual({ titulo: 'Ainda contestavel', apagado: false });
    expect(await est(casca)).toBeUndefined();
    expect(await est(ativo)).toEqual({ titulo: 'Ativo', apagado: false });
    // fotos dos limpos vão para a fila do Storage; as dos outros continuam vinculadas
    expect(await n(`SELECT count(*) AS n FROM balcao.foto WHERE sha256 IN ($1, $2) AND estado = 'apagar' AND anuncio_id IS NULL`, [sha(`f-${semHist}`), sha(`f-${comHist}`)])).toBe(2);
    expect(await n(`SELECT count(*) AS n FROM balcao.foto WHERE anuncio_id IN ($1, $2) AND estado = 'vinculada'`, [novo, caso])).toBe(2);
    // o dono não vê a casca vazia em "Meus anúncios"; o removido recente continua lá
    const meus = await R('anuncios_dono', dono.hash, { estado: 'removido' });
    expect(meus.status).toBe(200);
    expect((meus.corpo.itens as { id: string }[]).map((i) => i.id).sort()).toEqual([novo, caso, contestavel].sort());

    const existe = async (tabela: string, id: string): Promise<boolean> => (await n(`SELECT count(*) AS n FROM balcao.${tabela} WHERE id = $1`, [id])) === 1;
    expect([await existe('denuncia', denVelha), await existe('denuncia', denRecente), await existe('denuncia', denAberta)]).toEqual([false, true, true]);
    expect([await existe('decisao', dSubst), await existe('decisao', dAtual), await existe('decisao', dSumiu), await existe('decisao', dVive), await existe('decisao', dRecente)])
      .toEqual([false, true, false, true, true]);
    expect([await existe('contestacao', cVelha.c), await existe('decisao', cVelha.d), await existe('contestacao', cRecente.c), await existe('decisao', cRecente.d)])
      .toEqual([false, false, true, true]);
    expect([await existe('sancao', sVelha), await existe('decisao', dSanc)]).toEqual([false, true]);

    // a denúncia aberta é decidida: o anúncio dela sai no tick seguinte (só o conteúdo: agora tem histórico)
    await adm.query(`UPDATE balcao.denuncia SET estado = 'improcedente', encerrada_em = now() WHERE alvo_id = $1`, [caso]);
    await tick();
    expect(await est(caso)).toEqual({ titulo: null, apagado: true });
    const t2 = await tick();
    expect(Object.values(t2.corpo.retencao as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('o BFF (service_role) não chama expurgo nem apaga direto; só o tick faz isso', async () => {
    for (const sql of [`SELECT interno.retencao_executar()`, `SELECT interno.auditoria_expurgar()`, `DELETE FROM balcao.notificacao`, `DELETE FROM balcao.auditoria`, `SELECT * FROM balcao.outbox`, `UPDATE balcao.cota SET teto = 1`]) {
      const r = await bff[0]!.query(sql).then(() => 'permitido', (e: { code?: string }) => e.code ?? 'erro');
      expect(r, sql).toBe('42501');
    }
    expect(await n(`SELECT count(*) AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'api' AND p.proname ~* '(retencao|expurg)'`)).toBe(0);
    for (const papel of ['anon', 'authenticated']) {
      expect((await comoPapel(adm, papel, `SELECT api.tick_interno('{"req_id":"req-12345678"}'::jsonb, '{"lote":1}'::jsonb)`)).code).toBe('42501');
    }
  });
});

describe('tick interno', () => {
  it('suspensão vencida é encerrada uma única vez, mesmo com dois ticks simultâneos', async () => {
    const mod = await mkConta({ papel: 'moderador' });
    const alvo = await mkConta();
    const dec = (await q<{ id: string }>(`INSERT INTO balcao.decisao (alvo_id, afetado_id, moderador_id, acao, alvo_versao) VALUES ($1, $2, $3, 'pausar', 1) RETURNING id`, [crypto.randomUUID(), alvo.id, mod.id]))[0]!.id;
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [alvo.id]);
    await adm.query(`INSERT INTO balcao.sancao (conta_id, tipo, motivo, inicio, fim, decisao_id) VALUES ($1, 'suspensao', 'teste', now() - interval '2 days', now() - interval '1 second', $2)`, [alvo.id, dec]);
    const rs = await Promise.all([tick(bff[1] as pg.Client), tick(bff[2] as pg.Client), tick(bff[3] as pg.Client)]);
    expect(rs.every((r) => r.status === 200)).toBe(true);
    const somaSancoes = rs.reduce((a, r) => a + (Number(r.corpo.sancoes_expiradas) || 0), 0);
    expect(somaSancoes).toBe(1);
    expect((await q(`SELECT estado FROM balcao.conta WHERE id = $1`, [alvo.id]))[0]!.estado).toBe('ativa');
    expect(await n(`SELECT count(*) AS n FROM balcao.sancao WHERE conta_id = $1 AND encerrada_motivo = 'prazo'`, [alvo.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.notificacao WHERE conta_id = $1 AND tipo = 'sancao_encerrada'`, [alvo.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'sancao.encerrar' AND alvo_id = $1`, [alvo.id])).toBe(1);
  });

  it('trava consultiva: com outro tick em andamento, este sai "ocupado" sem fazer nada; depois roda; libera trava vencida da outbox', async () => {
    const seg = await mkConta();
    void seg;
    const id = await job('interno', 'tick_trava');
    await reservar('morto');
    await adm.query(`UPDATE balcao.outbox SET trava_ate = now() - interval '1 second' WHERE id = $1`, [id]);
    const lock = adm; // sessão separada das do BFF
    await lock.query(`SELECT pg_advisory_lock(7461601)`);
    try {
      const r = await tick();
      expect(r.corpo).toEqual({ ocupado: true });
      expect((await jobDe(id)).estado).toBe('processando');   // não mexeu
    } finally {
      await lock.query(`SELECT pg_advisory_unlock(7461601)`);
    }
    const r2 = await tick();
    expect(r2.corpo.ocupado).toBe(false);
    expect(r2.corpo.outbox_liberadas).toBeGreaterThanOrEqual(1);
    expect(await jobDe(id)).toMatchObject({ estado: 'pendente', tentativas: 1, executor: null });
    expect(r2.corpo.atividade).toBeGreaterThan(0);
    expect(Object.keys(r2.corpo).sort()).toEqual(['aguardando_diario', 'atividade', 'cadastros_a_limpar', 'canais_a_verificar', 'erros', 'exclusoes_concluidas', 'exclusoes_processadas', 'fila', 'ocupado', 'outbox_liberadas', 'retencao', 'sancoes_expiradas']);
  });

  it('exclusão vencida avança pelo tick; dois ticks simultâneos não duplicam; negativos de entrada', async () => {
    const D = await mkConta({ reauth: true });
    const adD = (await q<{ id: string }>(`INSERT INTO balcao.anuncio (dono_id, estado, tipo, categoria, titulo, descricao, aprovado_em) VALUES ($1, 'ativo', 'moeda', 'peca_avulsa', 't', 'd', now()) RETURNING id`, [D.id]))[0]!.id;
    expect((await R('exclusao_pedir', D.hash)).status).toBe(200);
    await adm.query(`UPDATE balcao.pedido_exclusao SET executar_em = now() - interval '1 second' WHERE conta_id = $1`, [D.id]);
    const rs = await Promise.all([tick(bff[4] as pg.Client), tick(bff[5] as pg.Client)]);
    expect(rs.reduce((a, r) => a + (Number(r.corpo.exclusoes_processadas) || 0), 0)).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito = 'executada'`, [D.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio_evento WHERE anuncio_id = $1 AND para = 'removido'`, [adD])).toBe(1);
    expect((await q(`SELECT estado, etapa FROM balcao.pedido_exclusao WHERE conta_id = $1`, [D.id]))[0]).toEqual({ estado: 'apagando', etapa: 'diario' });
    for (const dados of [{ lote: 0 }, { lote: 6 }, { lote: 1.5 }, { lote: '1' }, {}, { lote: 1, extra: 1 }]) expect((await RI('tick_interno', dados)).status, JSON.stringify(dados)).toBe(400);
    const r = await bff[0]!.query(`SELECT api.tick_interno('{"req_id":"x"}'::jsonb, '{"lote":1}'::jsonb) AS r`);
    expect((r.rows[0] as { r: Resp }).r.status).toBe(400);
  });
});

describe('0161: valor único das chamadas internas e filtro de canais na fila', () => {
  it('nonce_usar: gasta uma vez só (também em corrida), recusa formato inválido e limpa os vencidos', async () => {
    const nonce = crypto.randomBytes(16).toString('base64url');
    const rs = await Promise.all(bff.slice(0, 6).map((c) => RI('nonce_usar', { nonce }, c)));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    expect(await n(`SELECT count(*) AS n FROM balcao.nonce_interno WHERE nonce_hash = $1`, [sha(`nonce:${nonce}`)])).toBe(1);
    for (const dados of [{}, { nonce: 'curto' }, { nonce: 'a'.repeat(65) }, { nonce: 'com espaço aqui 1234567890' }, { nonce: 123 }, { nonce, extra: 1 }]) {
      expect((await RI('nonce_usar', dados)).status, JSON.stringify(dados)).toBe(400);
    }
    // vencido: a próxima chamada apaga
    await adm.query(`UPDATE balcao.nonce_interno SET expira_em = now() - interval '1 second' WHERE nonce_hash = $1`, [sha(`nonce:${nonce}`)]);
    expect((await RI('nonce_usar', { nonce: crypto.randomBytes(16).toString('base64url') })).status).toBe(201);
    expect(await n(`SELECT count(*) AS n FROM balcao.nonce_interno WHERE nonce_hash = $1`, [sha(`nonce:${nonce}`)])).toBe(0);
    for (const papel of ['anon', 'authenticated']) expect((await comoPapel(adm, papel, `SELECT api.nonce_usar('{"req_id":"req-12345678"}'::jsonb, '{"nonce":"${nonce}"}'::jsonb)`)).code).toBe('42501');
  });

  it('outbox_reservar com `canais`: cada executor só pega os jobs do seu canal; filtro inválido dá 400', async () => {
    await ligarCanal('filtro_a');
    await ligarCanal('filtro_b');
    const a = await job('filtro_a');
    const b = await job('filtro_b');
    const r = await RI('outbox_reservar', { executor: 'so-b', limite: 5, canais: ['filtro_b'] });
    expect(r.status).toBe(200);
    expect((r.corpo.itens as { id: number }[]).map((x) => x.id)).toEqual([b]);
    expect((await jobDe(a)).estado).toBe('pendente');
    for (const canais of [[], ['A'], [1], 'filtro_a', Array.from({ length: 11 }, () => 'x')]) {
      expect((await RI('outbox_reservar', { executor: 'x', canais })).status, JSON.stringify(canais)).toBe(400);
    }
    await adm.query(`DELETE FROM balcao.outbox WHERE id = ANY ($1::bigint[])`, [[a, b]]);
  });
});
