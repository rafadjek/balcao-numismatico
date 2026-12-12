import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, novoBanco, violacoes } from './suporte.ts';

/**
 * L5B1: o banco da negociação (0140). Banco real, 25 conexões reais como service_role (o BFF), relógio mexido reescrevendo datas.
 * Cobre A06 (ver contato), A29 (bloqueio), A31 (interesse), A32 (avaliação), A33 (reputação), A11 (favorito privado) e a denúncia de avaliação.
 */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ip_hmac: sha('ip-teste') });
const TEL_CLARO = '5511987654321';
let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const q = async <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows;
const n = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q<{ n: string }>(sql, p))[0]?.n);
async function rpc(c: pg.Client, fn: string, sessao: string | null, dados: unknown): Promise<Resp> {
  const r = await c.query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
const R = (fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> => rpc(bff[0] as pg.Client, fn, sessao, dados);

interface Conta { id: string; hash: string }
async function mkConta(estado = 'ativa'): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', $3)`, [id, sha(`e-${uniq()}`), estado]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day')`, [hash, id]);
  return { id, hash };
}
let mod: Conta;
const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };
const DADOS_MOEDA = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda ficticia de teste', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC', peso_g: 5.1, diametro_mm: 25, anomalias: ['mula'] } };
async function fotoPrivada(c: Conta): Promise<string> {
  return (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1000, 800, 600, $2) RETURNING id`, [c.id, sha(`f-${uniq()}`)]))[0]!.id;
}
interface Anu { id: string; versao: number }
async function pendente(dono: Conta): Promise<Anu> {
  const r = await R('anuncio_criar', dono.hash, DADOS_MOEDA);
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  const f1 = await fotoPrivada(dono); const f2 = await fotoPrivada(dono);
  const e = await R('anuncio_editar', dono.hash, { id: r.corpo.id, versao: r.corpo.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, JSON.stringify(e.corpo)).toBe(200);
  const x = await R('anuncio_acao', dono.hash, { id: r.corpo.id, acao: 'enviar', versao: e.corpo.versao });
  expect(x.status, JSON.stringify(x.corpo)).toBe(200);
  return { id: r.corpo.id as string, versao: x.corpo.versao as number };
}
async function ativo(dono: Conta): Promise<Anu> {
  const p = await pendente(dono);
  const d = await R('moderacao_decidir', mod.hash, { id: p.id, acao: 'aprovar', versao: p.versao, checklist: CHK });
  expect(d.status, JSON.stringify(d.corpo)).toBe(200);
  return { id: p.id, versao: d.corpo.versao as number };
}
/** Telefone "cifrado" fictício (bytes aleatórios): o banco só guarda e devolve o texto cifrado. */
async function comContato(c: Conta, habilitado = true): Promise<string> {
  const cifra = crypto.randomBytes(40);
  await adm.query(`INSERT INTO balcao.contato (conta_id, cifra, nonce, chave_versao, telefone_hmac, hmac_versao, habilitado_em) VALUES ($1, $2, $3, 1, $4, 1, ${habilitado ? 'now()' : 'NULL'})`,
    [c.id, cifra, crypto.randomBytes(12), sha(`tel-${uniq()}`)]);
  return cifra.toString('base64');
}
const registros = (conta: string): Promise<string[]> => q<{ resultado: string }>(`SELECT resultado FROM balcao.revelacao_contato WHERE conta_id = $1 ORDER BY id`, [conta]).then((r) => r.map((x) => x.resultado));
const interessar = async (c: Conta, a: Anu): Promise<void> => { expect((await R('interesse_registrar', c.hash, { anuncio_id: a.id })).status).toBe(201); };
/** Anúncio ativo, interesse do comprador e venda apontando o comprador. */
async function vendido(dono: Conta, comprador: Conta, valor: number | undefined = 12000): Promise<{ anuncio: string; versao: number; neg: string }> {
  const a = await ativo(dono);
  await interessar(comprador, a);
  const v = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: a.versao, comprador_id: comprador.id, ...(valor === undefined ? {} : { valor }) });
  expect(v.status, JSON.stringify(v.corpo)).toBe(200);
  const neg = (await q<{ id: string }>(`SELECT id FROM balcao.negociacao WHERE anuncio_id = $1 AND estado <> 'cancelada'`, [a.id]))[0]!.id;
  return { anuncio: a.id, versao: v.corpo.versao as number, neg };
}
async function negociada(dono: Conta, comprador: Conta): Promise<string> {
  const v = await vendido(dono, comprador);
  expect((await R('negociacao_confirmar', comprador.hash, { id: v.neg })).status).toBe(200);
  return v.neg;
}

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  // 0420: estes testes cobrem a fila de aprovação manual (publicacao_automatica = 0, o freio de emergência).
  await adm.query(`UPDATE balcao.config SET valor = '0' WHERE chave = 'publicacao_automatica'`);
  const l = await abrirLogins(adm, banco, 'service_role', 26);
  bff = l.clientes;
  fecharBff = l.fechar;
  await adm.query(`DELETE FROM balcao.papel`);
  mod = await mkConta();
  await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [mod.id]);
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('ver contato: 20 por dia de Brasília, tudo registrado (A06)', () => {
  it('25 revelações simultâneas: 20 OK e 5 com 429; as 25 ficam registradas; só o cifrado volta', async () => {
    const dono = await mkConta(); const comp = await mkConta();
    const cifra = await comContato(dono);
    const a = await ativo(dono);
    const rs = await Promise.all(bff.slice(0, 25).map((c) => rpc(c, 'contato_revelar', comp.hash, { anuncio_id: a.id })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(20);
    const negadas = rs.filter((r) => r.status === 429);
    expect(negadas).toHaveLength(5);
    expect(negadas.every((r) => r.corpo.codigo === 'LIMITE_ATINGIDO' && typeof r.corpo.retry_after === 'number' && typeof r.corpo.tentar_em === 'string')).toBe(true);
    const ok = rs.find((r) => r.status === 200)!;
    expect(Object.keys(ok.corpo).sort()).toEqual(['cifrado', 'conta_id', 'nonce', 'tipo', 'versao']);
    expect(ok.corpo.cifrado).toBe(cifra);
    expect(ok.corpo.conta_id).toBe(dono.id);
    expect(JSON.stringify(rs)).not.toContain(TEL_CLARO);
    const reg = await registros(comp.id);
    expect(reg).toHaveLength(25);
    expect(reg.filter((x) => x === 'permitida')).toHaveLength(20);
    expect(reg.filter((x) => x === 'negada_limite')).toHaveLength(5);
    // relógio: o dia de Brasília vira. Registros de 1 s antes da meia-noite não contam; 1 ms depois contam.
    await adm.query(`UPDATE balcao.revelacao_contato SET em = (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') - interval '1 second' WHERE conta_id = $1`, [comp.id]);
    expect((await R('contato_revelar', comp.hash, { anuncio_id: a.id })).status).toBe(200);
    await adm.query(`UPDATE balcao.revelacao_contato SET em = (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') + interval '1 millisecond' WHERE conta_id = $1 AND resultado = 'permitida'`, [comp.id]);
    for (let i = 0; i < 19; i++) await R('contato_revelar', comp.hash, { anuncio_id: a.id }); // completa 20 e passa
    const r429 = await R('contato_revelar', comp.hash, { anuncio_id: a.id });
    expect(r429.status).toBe(429);
    expect(r429.corpo.retry_after).toBeGreaterThan(0);
    expect(r429.corpo.retry_after).toBeLessThanOrEqual(86400);
  }, 120_000);

  it('NEGATIVO: a mesma conta sem a trava da conta passa de 20 (prova que a trava é o que segura)', async () => {
    await adm.query(`DROP SCHEMA IF EXISTS teste_nt CASCADE`);
    await adm.query(`CREATE SCHEMA teste_nt`);
    await adm.query(`CREATE TABLE teste_nt.rev (conta uuid NOT NULL, em timestamptz NOT NULL DEFAULT clock_timestamp())`);
    // Barreira determinística: todas contam ANTES de qualquer insert (cada uma espera o lock de teste que o adm segura até as 25 chegarem).
    await adm.query(`CREATE FUNCTION teste_nt.revelar(p uuid) RETURNS boolean LANGUAGE plpgsql AS $f$
      DECLARE v integer; BEGIN
        SELECT count(*) INTO v FROM teste_nt.rev WHERE conta = p;
        PERFORM pg_advisory_lock_shared(740141); PERFORM pg_advisory_unlock_shared(740141);
        IF v >= 20 THEN RETURN false; END IF; INSERT INTO teste_nt.rev (conta) VALUES (p); RETURN true; END $f$`);
    const conta = crypto.randomUUID();
    const banco = (await q<{ d: string }>(`SELECT current_database() AS d`))[0]!.d;
    const cs = await Promise.all(Array.from({ length: 25 }, () => conectarAdmin(banco)));
    await adm.query(`SELECT pg_advisory_lock(740141)`);
    let ext: boolean[];
    try {
      const pend = cs.map(async (c) => (await c.query<{ r: boolean }>(`SELECT teste_nt.revelar($1) AS r`, [conta])).rows[0]!.r);
      for (let i = 0; i < 400 && (await n(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 740141 AND NOT granted`)) < 25; i++) await new Promise((r) => setTimeout(r, 50));
      expect(await n(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 740141 AND NOT granted`)).toBe(25);
      await adm.query(`SELECT pg_advisory_unlock(740141)`);
      ext = await Promise.all(pend);
    } finally {
      await Promise.all(cs.map((c) => c.end().catch(() => {})));
    }
    expect(ext.filter(Boolean).length).toBe(25);   // todas contaram 0 antes de inserir: sem a trava, passa de 20 sempre
    await adm.query(`DROP SCHEMA teste_nt CASCADE`);
  }, 60_000);

  it('negadas também ficam registradas: caso próprio, anúncio não ativo, vendedor suspenso, quem pede suspenso, sem consentimento, sem telefone', async () => {
    const dono = await mkConta(); const comp = await mkConta();
    await comContato(dono);
    const a = await ativo(dono);
    // caso próprio
    const proprio = await R('contato_revelar', dono.hash, { anuncio_id: a.id });
    expect([proprio.status, proprio.corpo.codigo]).toEqual([403, 'CASO_PROPRIO']);
    expect(await registros(dono.id)).toEqual(['negada_proprio']);
    // anúncio pausado: 404 e registro
    const p = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'pausar', versao: a.versao, motivo: 'viagem' });
    expect(p.status, JSON.stringify(p.corpo)).toBe(200);
    expect((await R('contato_revelar', comp.hash, { anuncio_id: a.id })).status).toBe(404);
    expect(await registros(comp.id)).toEqual(['negada_anuncio']);
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'reativar', versao: p.corpo.versao })).status).toBe(200);
    expect((await R('contato_revelar', comp.hash, { anuncio_id: a.id })).status).toBe(200);
    // vendedor suspenso: o anúncio some
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [dono.id]);
    expect((await R('contato_revelar', comp.hash, { anuncio_id: a.id })).status).toBe(404);
    await adm.query(`UPDATE balcao.conta SET estado = 'ativa' WHERE id = $1`, [dono.id]);
    // quem pede suspenso
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [comp.id]);
    const sus = await R('contato_revelar', comp.hash, { anuncio_id: a.id });
    expect([sus.status, sus.corpo.codigo]).toEqual([403, 'CONTA_SUSPENSA']);
    await adm.query(`UPDATE balcao.conta SET estado = 'ativa' WHERE id = $1`, [comp.id]);
    expect(await registros(comp.id)).toEqual(['negada_anuncio', 'permitida', 'negada_anuncio', 'negada_conta']);
    // sem consentimento (C1 pendente: o contrato só tem SEM_CONTATO)
    await adm.query(`UPDATE balcao.contato SET habilitado_em = NULL WHERE conta_id = $1`, [dono.id]);
    const sc = await R('contato_revelar', comp.hash, { anuncio_id: a.id });
    expect([sc.status, sc.corpo.codigo]).toEqual([409, 'SEM_CONTATO']);
    await adm.query(`DELETE FROM balcao.contato WHERE conta_id = $1`, [dono.id]);
    expect((await R('contato_revelar', comp.hash, { anuncio_id: a.id })).corpo.codigo).toBe('SEM_CONTATO');
    expect((await registros(comp.id)).slice(-2)).toEqual(['negada_sem_contato', 'negada_sem_contato']);
    // sem telefone/consentimento não gasta o limite
    expect(await n(`SELECT count(*) AS n FROM balcao.revelacao_contato WHERE conta_id = $1 AND resultado = 'permitida'`, [comp.id])).toBe(1);
  });

  it('entrada inválida e sem sessão não gravam nada; anúncio inexistente dá 404 sem registro', async () => {
    const comp = await mkConta();
    expect((await R('contato_revelar', null, { anuncio_id: crypto.randomUUID() })).status).toBe(401);
    expect((await R('contato_revelar', comp.hash, { anuncio_id: 'x' })).status).toBe(400);
    expect((await R('contato_revelar', comp.hash, { anuncio_id: crypto.randomUUID(), extra: 1 })).status).toBe(400);
    expect((await R('contato_revelar', comp.hash, { anuncio_id: crypto.randomUUID() })).status).toBe(404);
    expect(await registros(comp.id)).toEqual([]);
  });
});

describe('bloqueio nos dois sentidos (A29), interesse (A31) e favorito privado (A11)', () => {
  it('quem bloqueou e quem foi bloqueado não registram interesse nem revelam contato; reversível; some o anúncio do bloqueado', async () => {
    const a1 = await mkConta(); const b1 = await mkConta(); const c1 = await mkConta();
    await comContato(a1); await comContato(b1);
    const anA = await ativo(a1); const anB = await ativo(b1);
    // B favorita o anúncio de A e C registra interesse antes de qualquer bloqueio
    expect((await R('favorito_definir', b1.hash, { anuncio_id: anA.id, ativo: true })).status).toBe(200);
    await interessar(b1, anA); await interessar(c1, anA);
    expect(((await R('interesses_listar', a1.hash, { anuncio_id: anA.id })).corpo.itens as unknown[])).toHaveLength(2);
    // A bloqueia B
    expect((await R('bloqueio_definir', a1.hash, { conta_id: b1.id, ativo: true })).status).toBe(200);
    expect((await R('bloqueio_definir', a1.hash, { conta_id: b1.id, ativo: true })).status).toBe(200); // idempotente
    const lista = (await R('interesses_listar', a1.hash, { anuncio_id: anA.id })).corpo.itens as Array<{ conta_id: string }>;
    expect(lista.map((x) => x.conta_id)).toEqual([c1.id]); // B não aparece como interessado
    const rev = await R('contato_revelar', b1.hash, { anuncio_id: anA.id });
    expect([rev.status, rev.corpo.codigo]).toEqual([403, 'BLOQUEADO']);
    expect((await registros(b1.id))).toEqual(['negada_bloqueio']);
    expect((await R('interesse_registrar', b1.hash, { anuncio_id: anA.id })).corpo.codigo).toBe('BLOQUEADO'); // vale mesmo com interesse anterior
    await R('interesse_remover', b1.hash, { anuncio_id: anA.id });
    expect((await R('favorito_definir', b1.hash, { anuncio_id: anA.id, ativo: true })).status).toBe(404);
    // sentido inverso: A (quem bloqueou) não vê o anúncio de B nem revela o contato de B, nem registra interesse
    expect((await R('favorito_definir', a1.hash, { anuncio_id: anB.id, ativo: true })).status).toBe(404);
    expect((await R('interesse_registrar', a1.hash, { anuncio_id: anB.id })).corpo.codigo).toBe('BLOQUEADO');
    expect((await R('contato_revelar', a1.hash, { anuncio_id: anB.id })).corpo.codigo).toBe('BLOQUEADO');
    // quem bloqueou não vê os anúncios do bloqueado nos favoritos; o bloqueado também não vê os de quem bloqueou
    await adm.query(`INSERT INTO balcao.favorito (conta_id, anuncio_id) VALUES ($1, $2), ($3, $4) ON CONFLICT DO NOTHING`, [a1.id, anB.id, b1.id, anA.id]);
    expect((await R('favoritos_listar', a1.hash)).corpo.itens).toEqual([]);
    expect((await R('favoritos_listar', b1.hash)).corpo.itens).toEqual([]);
    // só vejo quem EU bloqueei
    expect(((await R('bloqueios_listar', a1.hash)).corpo.itens as Array<{ conta_id: string }>).map((x) => x.conta_id)).toEqual([b1.id]);
    expect((await R('bloqueios_listar', b1.hash)).corpo.itens).toEqual([]);
    // bloqueio de B contra C também vale para C (sentido inverso para revelar)
    expect((await R('bloqueio_definir', b1.hash, { conta_id: c1.id, ativo: true })).status).toBe(200);
    expect((await R('contato_revelar', c1.hash, { anuncio_id: anB.id })).corpo.codigo).toBe('BLOQUEADO');
    // reversível
    expect((await R('bloqueio_definir', a1.hash, { conta_id: b1.id, ativo: false })).status).toBe(200);
    expect((await R('contato_revelar', b1.hash, { anuncio_id: anA.id })).status).toBe(200);
    expect((await R('interesse_registrar', b1.hash, { anuncio_id: anA.id })).status).toBe(201);
    expect(((await R('favoritos_listar', b1.hash)).corpo.itens as unknown[])).toHaveLength(1);
    // negativos
    expect((await R('bloqueio_definir', a1.hash, { conta_id: a1.id, ativo: true })).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await R('bloqueio_definir', a1.hash, { conta_id: crypto.randomUUID(), ativo: true })).status).toBe(404);
    expect((await R('bloqueio_definir', a1.hash, { conta_id: b1.id, ativo: 'sim' })).status).toBe(400);
    expect((await R('bloqueio_definir', null, { conta_id: b1.id, ativo: true })).status).toBe(401);
    expect((await adm.query(`INSERT INTO balcao.bloqueio (bloqueador_id, bloqueado_id) VALUES ($1, $1)`, [a1.id]).catch((e: { code: string }) => e.code))).toBe('23514');
  }, 120_000);

  it('interesse: um por anúncio, só em anúncio ativo, não no próprio; o vendedor vê só o nome de exibição', async () => {
    const dono = await mkConta(); const x = await mkConta(); const y = await mkConta();
    const a = await ativo(dono);
    await interessar(x, a);
    const dup = await R('interesse_registrar', x.hash, { anuncio_id: a.id });
    expect([dup.status, dup.corpo.codigo]).toEqual([409, 'CONFLITO']);
    expect(await n(`SELECT count(*) AS n FROM balcao.interesse WHERE anuncio_id = $1`, [a.id])).toBe(1);
    expect((await R('interesse_registrar', dono.hash, { anuncio_id: a.id })).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await R('interesse_registrar', y.hash, { anuncio_id: crypto.randomUUID() })).status).toBe(404);
    const rasc = await R('anuncio_criar', dono.hash, DADOS_MOEDA);
    expect((await R('interesse_registrar', y.hash, { anuncio_id: rasc.corpo.id })).status).toBe(404); // rascunho
    const l = await R('interesses_listar', dono.hash, { anuncio_id: a.id });
    expect(l.status).toBe(200);
    const it = (l.corpo.itens as Array<Record<string, unknown>>)[0]!;
    expect(Object.keys(it).sort()).toEqual(['conta_id', 'em', 'nome']);
    expect(it.nome).toBe('Pessoa Ficticia');
    expect(JSON.stringify(l.corpo)).not.toMatch(/mail|telefone|cifra|hmac/i);
    expect((await R('interesses_listar', x.hash, { anuncio_id: a.id })).status).toBe(404); // quem não é dono
    expect((await R('interesses_listar', dono.hash, { anuncio_id: 'x' })).status).toBe(400);
    // conta suspensa não vê interessado; remover é do próprio
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [x.id]);
    expect((await R('interesses_listar', dono.hash, { anuncio_id: a.id })).corpo.itens).toEqual([]);
    await adm.query(`UPDATE balcao.conta SET estado = 'ativa' WHERE id = $1`, [x.id]);
    expect((await R('interesse_remover', y.hash, { anuncio_id: a.id })).status).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.interesse WHERE anuncio_id = $1`, [a.id])).toBe(1);
    expect((await R('interesse_remover', x.hash, { anuncio_id: a.id })).status).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.interesse WHERE anuncio_id = $1`, [a.id])).toBe(0);
  }, 60_000);

  it('favorito é privado e sem contador', async () => {
    const dono = await mkConta(); const x = await mkConta(); const y = await mkConta();
    const a = await ativo(dono);
    const f = await R('favorito_definir', x.hash, { anuncio_id: a.id, ativo: true });
    expect(Object.keys(f.corpo).sort()).toEqual(['anuncio_id', 'favorito']);
    expect(((await R('favoritos_listar', x.hash)).corpo.itens as unknown[])).toHaveLength(1);
    expect((await R('favoritos_listar', y.hash)).corpo.itens).toEqual([]);
    expect((await R('favoritos_listar', dono.hash)).corpo.itens).toEqual([]);
    expect(JSON.stringify((await R('favoritos_listar', x.hash)).corpo)).not.toMatch(/contagem|total|count|curtid/i);
    expect((await R('favorito_definir', x.hash, { anuncio_id: a.id, ativo: false })).status).toBe(200);
    expect((await R('favoritos_listar', x.hash)).corpo.itens).toEqual([]);
    expect((await R('favorito_definir', x.hash, { anuncio_id: crypto.randomUUID(), ativo: true })).status).toBe(404);
    expect((await R('favorito_definir', x.hash, { anuncio_id: a.id })).status).toBe(400);
  }, 60_000);
});

describe('negociação: vendedor aponta, comprador confirma, confirmar × desfazer (A21, 6.5)', () => {
  it('vender com comprador: só entre interessados; cria a negociação; confirmar é só do comprador; desfazer depois dá COMPRADOR_JA_CONFIRMOU', async () => {
    const dono = await mkConta(); const comp = await mkConta(); const outro = await mkConta(); const terc = await mkConta();
    const a = await ativo(dono);
    // comprador que não registrou interesse, ele mesmo e valor sem comprador: recusados sem efeito
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: a.versao, comprador_id: outro.id, valor: 12000 })).status).toBe(400);
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: a.versao, comprador_id: dono.id })).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: a.versao, valor: 12000 })).status).toBe(400);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.anuncio WHERE id = $1`, [a.id]))[0]!.estado).toBe('ativo');
    expect(await n(`SELECT count(*) AS n FROM balcao.negociacao WHERE anuncio_id = $1`, [a.id])).toBe(0);
    await interessar(comp, a);
    const v = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: a.versao, comprador_id: comp.id, valor: 12000 });
    expect(v.status, JSON.stringify(v.corpo)).toBe(200);
    const ng = (await q<Record<string, unknown>>(`SELECT * FROM balcao.negociacao WHERE anuncio_id = $1`, [a.id]))[0]!;
    expect([ng.estado, ng.vendedor_id, ng.comprador_id, String(ng.valor_declarado)]).toEqual(['aguardando', dono.id, comp.id, '12000']);
    // terceiro e vendedor não confirmam; o comprador sim, uma vez
    expect((await R('negociacao_confirmar', terc.hash, { id: ng.id })).status).toBe(404);
    expect((await R('negociacao_confirmar', dono.hash, { id: ng.id })).status).toBe(404);
    expect((await R('negociacao_confirmar', comp.hash, { id: 'x' })).status).toBe(400);
    const c = await R('negociacao_confirmar', comp.hash, { id: ng.id });
    expect([c.status, c.corpo.estado]).toEqual([200, 'confirmada']);
    expect((await R('negociacao_confirmar', comp.hash, { id: ng.id })).corpo.codigo).toBe('JA_DECIDIDO');
    const d = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'desfazer', versao: v.corpo.versao });
    expect([d.status, d.corpo.codigo]).toEqual([409, 'COMPRADOR_JA_CONFIRMOU']);
    // amostra de preço só registrada (M4)
    const dc = (await q<{ dados_comparacao: Record<string, any> }>(`SELECT dados_comparacao FROM balcao.negociacao WHERE id = $1`, [ng.id]))[0]!.dados_comparacao; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(dc.amostra_valida).toBe(true);
    expect(dc.item).toMatchObject({ denominacao: '200 Réis', ano: 1900, conservacao: 'MBC' });
    // lista das minhas negociações
    const mine = (await R('negociacoes_minhas', comp.hash)).corpo.itens as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(mine).toHaveLength(1);
    expect([mine[0]!.papel, mine[0]!.estado, mine[0]!.avaliada]).toEqual(['comprador', 'confirmada', false]);
    expect((await R('negociacoes_minhas', terc.hash)).corpo.itens).toEqual([]);
  }, 60_000);

  it('desfazer sem confirmação cancela a negociação e libera nova venda; venda sem comprador continua valendo', async () => {
    const dono = await mkConta(); const c1 = await mkConta(); const c2 = await mkConta();
    const v = await vendido(dono, c1);
    const d = await R('anuncio_acao', dono.hash, { id: v.anuncio, acao: 'desfazer', versao: v.versao });
    expect(d.status, JSON.stringify(d.corpo)).toBe(200);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.negociacao WHERE id = $1`, [v.neg]))[0]!.estado).toBe('cancelada');
    expect((await R('negociacao_confirmar', c1.hash, { id: v.neg })).corpo.codigo).toBe('TRANSICAO_INVALIDA');
    await interessar(c2, { id: v.anuncio, versao: 0 });
    const v2 = await R('anuncio_acao', dono.hash, { id: v.anuncio, acao: 'vender', versao: d.corpo.versao, comprador_id: c2.id });
    expect(v2.status, JSON.stringify(v2.corpo)).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.negociacao WHERE anuncio_id = $1 AND estado <> 'cancelada'`, [v.anuncio])).toBe(1);
    // sem comprador: marca vendido como antes, sem negociação
    const a2 = await ativo(dono);
    expect((await R('anuncio_acao', dono.hash, { id: a2.id, acao: 'vender', versao: a2.versao })).status).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.negociacao WHERE anuncio_id = $1`, [a2.id])).toBe(0);
  }, 60_000);

  it('confirmar × desfazer ao mesmo tempo: só um vence e o estado fica coerente', async () => {
    const dono = await mkConta(); const comp = await mkConta();
    const venceu = { confirmar: 0, desfazer: 0 };
    for (let i = 0; i < 6; i++) {
      const v = await vendido(dono, comp);
      const [c, d] = await Promise.all([
        rpc(bff[1] as pg.Client, 'negociacao_confirmar', comp.hash, { id: v.neg }),
        rpc(bff[2] as pg.Client, 'anuncio_acao', dono.hash, { id: v.anuncio, acao: 'desfazer', versao: v.versao }),
      ]);
      expect([c.status === 200, d.status === 200].filter(Boolean), `${JSON.stringify(c)} ${JSON.stringify(d)}`).toHaveLength(1);
      const ng = (await q<{ estado: string }>(`SELECT estado FROM balcao.negociacao WHERE id = $1`, [v.neg]))[0]!.estado;
      const an = (await q<{ estado: string; confirmado_venda_em: string | null }>(`SELECT estado, confirmado_venda_em FROM balcao.anuncio WHERE id = $1`, [v.anuncio]))[0]!;
      if (c.status === 200) { venceu.confirmar++; expect([ng, an.estado, an.confirmado_venda_em !== null]).toEqual(['confirmada', 'vendido', true]); expect(d.corpo.codigo).toBe('COMPRADOR_JA_CONFIRMOU'); }
      else { venceu.desfazer++; expect([ng, an.estado, an.confirmado_venda_em]).toEqual(['cancelada', 'ativo', null]); expect(c.status).toBe(409); }
    }
    expect(venceu.confirmar + venceu.desfazer).toBe(6);
  }, 120_000);
});

describe('avaliação (A32), reputação (A33) e denúncia de avaliação', () => {
  it('avaliar só após confirmação das duas partes, só o comprador, uma por negociação; nota 1 a 5; comentário até 300', async () => {
    const dono = await mkConta(); const comp = await mkConta(); const terc = await mkConta();
    const v = await vendido(dono, comp);
    const ava = (c: Conta, neg: string, extra: Record<string, unknown> = { nota: 5 }): Promise<Resp> => R('avaliacao_criar', c.hash, { negociacao_id: neg, ...extra });
    // antes da confirmação: ninguém avalia
    expect((await ava(comp, v.neg)).corpo.codigo).toBe('AVALIACAO_NAO_PERMITIDA');
    expect((await ava(dono, v.neg)).status).toBe(403);
    expect((await ava(terc, v.neg)).status).toBe(403);
    expect((await ava(comp, crypto.randomUUID())).status).toBe(403);
    expect((await R('negociacao_confirmar', comp.hash, { id: v.neg })).status).toBe(200);
    // depois: vendedor e terceiro seguem negados
    expect((await ava(dono, v.neg)).status).toBe(403);
    expect((await ava(terc, v.neg)).status).toBe(403);
    // validação
    for (const ruim of [{ nota: 0 }, { nota: 6 }, { nota: 2.5 }, { nota: '5' }, {}, { nota: 4, comentario: 'x'.repeat(301) }, { nota: 4, comentario: '   ' }, { nota: 4, extra: 1 }]) {
      expect((await ava(comp, v.neg, ruim)).status, JSON.stringify(ruim)).toBe(400);
    }
    expect(await n(`SELECT count(*) AS n FROM balcao.avaliacao`)).toBe(0);
    const ok = await ava(comp, v.neg, { nota: 4, comentario: 'x'.repeat(300) });
    expect(ok.status, JSON.stringify(ok.corpo)).toBe(201);
    const dup = await ava(comp, v.neg, { nota: 1 });
    expect([dup.status, dup.corpo.codigo]).toEqual([409, 'CONFLITO']);
    expect(await n(`SELECT count(*) AS n FROM balcao.avaliacao WHERE negociacao_id = $1`, [v.neg])).toBe(1);
    expect((await q<{ avaliador_id: string; avaliado_id: string; nota: number }>(`SELECT avaliador_id, avaliado_id, nota FROM balcao.avaliacao WHERE negociacao_id = $1`, [v.neg]))[0]).toEqual({ avaliador_id: comp.id, avaliado_id: dono.id, nota: 4 });
    // negociação cancelada não permite avaliar
    const v2 = await vendido(dono, comp);
    await R('anuncio_acao', dono.hash, { id: v2.anuncio, acao: 'desfazer', versao: v2.versao });
    expect((await ava(comp, v2.neg)).status).toBe(403);
    expect((await R('avaliacao_criar', null, { negociacao_id: v.neg, nota: 5 })).status).toBe(401);
  }, 120_000);

  it('reputação: sem negociação mostra zeros; com 2 avaliações só a contagem; com 3 a nota média; removida não conta', async () => {
    const dono = await mkConta();
    const vazio = await R('perfil_reputacao', null, { conta_id: dono.id });
    expect(vazio.status).toBe(200);
    expect(vazio.corpo).toMatchObject({ conta_id: dono.id, uf: 'SP', negociacoes_confirmadas: 0, avaliacoes: 0, nota_media: null });
    expect(typeof vazio.corpo.membro_desde).toBe('string');
    expect(Object.keys(vazio.corpo).sort()).toEqual(['avaliacoes', 'conta_id', 'membro_desde', 'negociacoes_confirmadas', 'nome', 'nota_media', 'uf']); // sem e-mail, telefone ou selo
    const compradores = [await mkConta(), await mkConta(), await mkConta()];
    const notas = [5, 4, 3];
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const neg = await negociada(dono, compradores[i]!);
      const av = await R('avaliacao_criar', compradores[i]!.hash, { negociacao_id: neg, nota: notas[i], comentario: `nota ${notas[i]}` });
      expect(av.status, JSON.stringify(av.corpo)).toBe(201);
      ids.push(av.corpo.id as string);
      const p = (await R('perfil_reputacao', null, { conta_id: dono.id })).corpo;
      expect([p.negociacoes_confirmadas, p.avaliacoes, p.nota_media]).toEqual([i + 1, i + 1, i + 1 >= 3 ? 4 : null]);
    }
    await adm.query(`UPDATE balcao.avaliacao SET estado = 'removida' WHERE id = $1`, [ids[2]]);
    const p2 = (await R('perfil_reputacao', null, { conta_id: dono.id })).corpo;
    expect([p2.avaliacoes, p2.nota_media]).toEqual([2, null]);
    // o comprador também soma a negociação confirmada ao perfil
    expect((await R('perfil_reputacao', null, { conta_id: compradores[0]!.id })).corpo.negociacoes_confirmadas).toBe(1);
    // negativos
    expect((await R('perfil_reputacao', null, { conta_id: crypto.randomUUID() })).status).toBe(404);
    expect((await R('perfil_reputacao', null, { conta_id: 'x' })).status).toBe(400);
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [dono.id]);
    expect((await R('perfil_reputacao', null, { conta_id: dono.id })).status).toBe(404);
  }, 180_000);

  it('denúncia de avaliação (antes 404): terceiro e vendedor denunciam; o autor não; duplicada, inexistente e removida são recusadas', async () => {
    const dono = await mkConta(); const comp = await mkConta(); const terc = await mkConta();
    const neg = await negociada(dono, comp);
    const av = await R('avaliacao_criar', comp.hash, { negociacao_id: neg, nota: 1, comentario: 'texto ficticio da avaliacao' });
    const alvo = av.corpo.id as string;
    const den = (c: Conta, id: string = alvo): Promise<Resp> => R('denuncia_criar', c.hash, { alvo_tipo: 'avaliacao', alvo_id: id, motivo: 'abuso' });
    expect((await den(terc)).status).toBe(202);
    expect((await den(dono)).status).toBe(202);
    expect((await den(terc)).corpo.codigo).toBe('DENUNCIA_DUPLICADA');
    expect((await den(comp)).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await den(terc, crypto.randomUUID())).status).toBe(404);
    expect((await R('denuncia_criar', terc.hash, { alvo_tipo: 'avaliacao', alvo_id: alvo, motivo: 'inventado' })).status).toBe(400);
    expect(await n(`SELECT count(*) AS n FROM balcao.denuncia WHERE alvo_tipo = 'avaliacao' AND alvo_id = $1`, [alvo])).toBe(2);
    await adm.query(`UPDATE balcao.avaliacao SET estado = 'removida' WHERE id = $1`, [alvo]);
    expect((await den(await mkConta())).status).toBe(404);
    // alvo de anúncio e de conta seguem como na 0131
    const a = await ativo(dono);
    expect((await R('denuncia_criar', terc.hash, { alvo_tipo: 'anuncio', alvo_id: a.id, motivo: 'fraude' })).status).toBe(202);
    expect((await R('denuncia_criar', terc.hash, { alvo_tipo: 'conta', alvo_id: comp.id, motivo: 'fraude' })).status).toBe(202);
  }, 120_000);
});

describe('segurança: nenhum contato em claro, permissões e catálogo', () => {
  it('o banco não tem o telefone em claro; as tabelas novas só aceitam o que devem; balcao_app não lê o contato', async () => {
    const tabelas = ['favorito', 'interesse', 'bloqueio', 'negociacao', 'avaliacao', 'revelacao_contato'];
    for (const t of tabelas) expect(await n(`SELECT count(*) AS n FROM balcao.${t} x WHERE x::text LIKE $1`, [`%${TEL_CLARO}%`])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.revelacao_contato x WHERE x::text ~* '(cifra|nonce|telefone_hmac)'`)).toBe(0); // o registro não guarda o contato
    const rls = await q<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relnamespace = 'balcao'::regnamespace AND relname = ANY ($1)`, [tabelas]);
    expect(rls).toHaveLength(6);
    expect(rls.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
    for (const t of tabelas) for (const papel of ['anon', 'authenticated', 'service_role', 'balcao_leitura']) {
      expect((await comoPapel(adm, papel, `SELECT 1 FROM balcao.${t} LIMIT 1`)).ok, `${papel} em ${t}`).toBe(false);
    }
    expect((await comoPapel(adm, 'balcao_app', `UPDATE balcao.revelacao_contato SET resultado = 'permitida'`)).code).toBe('42501'); // só acrescenta
    // DELETE: só a retenção de 6 meses da 0160 apaga o registro (operacao.test.ts)
    expect((await comoPapel(adm, 'balcao_app', `SELECT cifra FROM balcao.contato LIMIT 1`)).code).toBe('42501');
    expect(await violacoes(adm)).toEqual([]);
  });

  it('as 12 RPCs novas: dono balcao_app, SECURITY DEFINER, search_path vazio, EXECUTE só para service_role', async () => {
    const nomes = ['favorito_definir', 'favoritos_listar', 'interesse_registrar', 'interesse_remover', 'interesses_listar', 'bloqueio_definir', 'bloqueios_listar',
      'contato_revelar', 'negociacao_confirmar', 'negociacoes_minhas', 'avaliacao_criar', 'perfil_reputacao'];
    const f = await q<{ nome: string; definer: boolean; cfg: boolean; dono: string; sr: boolean; an: boolean; au: boolean; pub: boolean }>(
      `SELECT p.proname AS nome, p.prosecdef AS definer, p.proconfig @> ARRAY['search_path=""'] AS cfg, pg_get_userbyid(p.proowner) AS dono,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr, has_function_privilege('anon', p.oid, 'EXECUTE') AS an,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS au, EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS pub
         FROM pg_proc p WHERE p.pronamespace = 'api'::regnamespace AND p.proname = ANY ($1) ORDER BY 1`, [nomes]);
    expect(f.map((x) => x.nome)).toEqual([...nomes].sort());
    for (const x of f) expect([x.definer, x.cfg, x.dono, x.sr, x.an, x.au, x.pub], x.nome).toEqual([true, true, 'balcao_app', true, false, false, false]);
    const i = await q<{ nome: string; sr: boolean }>(`SELECT p.proname AS nome, has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr FROM pg_proc p WHERE p.pronamespace = 'interno'::regnamespace AND p.proname IN ('bloqueado_entre', 'revelacao_registrar')`);
    expect(i).toHaveLength(2);
    expect(i.every((x) => !x.sr)).toBe(true);
    expect(await n(`SELECT count(*) AS n FROM balcao.config WHERE chave = 'revelacao_limite_dia' AND valor = '20'::jsonb`)).toBe(1);
    expect((await adm.query(`UPDATE balcao.config SET valor = '0'::jsonb WHERE chave = 'revelacao_limite_dia'`).catch((e: { code: string }) => e.code))).toBe('23514'); // fora da faixa
  });
});

describe('0141: favoritos em formato de cartão e negociações com código e título (L5B2)', () => {
  it('favoritos_listar traz tipo, categoria, replica, foto e vendedor (só id, nome, uf); nada de e-mail, telefone ou dono além do vendedor; bloqueado some', async () => {
    const dono = await mkConta(); const comp = await mkConta();
    await comContato(dono);
    const a = await ativo(dono);
    expect((await R('favorito_definir', comp.hash, { anuncio_id: a.id, ativo: true })).status).toBe(200);
    const l = await R('favoritos_listar', comp.hash, {});
    expect(l.status).toBe(200);
    const it0 = (l.corpo.itens as Array<Record<string, any>>)[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(it0).toMatchObject({ id: a.id, tipo: 'moeda', categoria: 'peca_avulsa', replica: false, estado: 'ativo', preco_centavos: 15000 });
    expect(it0.codigo).toMatch(/^#NUM-\d+$/);
    expect(Object.keys(it0.vendedor).sort()).toEqual(['id', 'nome', 'uf']);
    expect(it0.vendedor).toMatchObject({ id: dono.id, nome: 'Pessoa Ficticia', uf: 'SP' });
    expect(it0.foto).toMatchObject({ largura: 800, altura: 600 });
    expect(JSON.stringify(l.corpo)).not.toMatch(/cifra|nonce|telefone|email/i);
    expect((await R('bloqueio_definir', dono.hash, { conta_id: comp.id, ativo: true })).status).toBe(200);
    expect((await R('favoritos_listar', comp.hash, {})).corpo.itens).toEqual([]);   // NEGATIVO: o bloqueado não vê
    expect((await R('favoritos_listar', null, {})).status).toBe(401);
    expect((await R('favoritos_listar', comp.hash, { extra: 1 })).status).toBe(400);
  });
  it('negociacoes_minhas traz codigo e titulo do anúncio para as duas partes e nada a mais da outra parte', async () => {
    const dono = await mkConta(); const comp = await mkConta(); const fora = await mkConta();
    const a = await ativo(dono);
    expect((await R('interesse_registrar', comp.hash, { anuncio_id: a.id })).status).toBe(201);
    const v = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: a.versao, comprador_id: comp.id, valor: 12000 });
    expect(v.status, JSON.stringify(v.corpo)).toBe(200);
    for (const c of [dono, comp]) {
      const l = await R('negociacoes_minhas', c.hash, {});
      const x = (l.corpo.itens as Array<Record<string, any>>)[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(x.codigo).toMatch(/^#NUM-\d+$/);
      expect(x.titulo).toBe('Moeda ficticia de teste');
      expect(Object.keys(x.outra_parte).sort()).toEqual(['conta_id', 'nome']);
    }
    expect((await R('negociacoes_minhas', fora.hash, {})).corpo.itens).toEqual([]);   // NEGATIVO: terceiros não veem
  });
  it('as duas RPCs continuam SECURITY DEFINER, search_path vazio, dono balcao_app e EXECUTE só para service_role (o inventário de 80 não mudou)', async () => {
    const f = await q<{ nome: string; definer: boolean; cfg: boolean; dono: string; sr: boolean; an: boolean; au: boolean; pub: boolean }>(
      `SELECT p.proname AS nome, p.prosecdef AS definer, COALESCE('search_path=""' = ANY (p.proconfig), false) AS cfg, pg_get_userbyid(p.proowner) AS dono,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr, has_function_privilege('anon', p.oid, 'EXECUTE') AS an,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS au, EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS pub
         FROM pg_proc p WHERE p.pronamespace = 'api'::regnamespace AND p.proname IN ('favoritos_listar', 'negociacoes_minhas') ORDER BY 1`);
    expect(f.map((x) => x.nome)).toEqual(['favoritos_listar', 'negociacoes_minhas']);
    for (const x of f) expect([x.definer, x.cfg, x.dono, x.sr, x.an, x.au, x.pub], x.nome).toEqual([true, true, 'balcao_app', true, false, false, false]);
    expect((await executar(m)).aplicadas).toEqual([]);   // reaplicar não muda nada
  });
});
