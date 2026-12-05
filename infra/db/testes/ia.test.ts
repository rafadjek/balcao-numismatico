import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/**
 * M2 (0240 + 0241): IA por foto no banco. Reserva (consentimento, foto própria, canal, limites com corrida), conclusão (sucesso, falha e não enviado),
 * conferência e bloqueio do envio (A55), moderação vê `ia` (A62), retenção de 30 dias e exclusão da conta.
 * Banco real; o relógio "anda" reescrevendo datas.
 */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
const VER = 'ia-2026-12-05';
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
const R = (fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> => rpc(bff[0] as pg.Client, fn, sessao, dados);

interface Conta { id: string; hash: string }
async function mkConta(estado = 'ativa'): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', $3)`, [id, sha(`e-${uniq()}`), estado]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day')`, [hash, id]);
  return { id, hash };
}
async function foto(dono: string, estado = 'privada'): Promise<string> {
  return (await q<{ id: string }>(
    `INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256, reservado_ate)
     VALUES ($1, $2, CASE WHEN $2 = 'reservada' THEN NULL ELSE 1000 END, CASE WHEN $2 = 'reservada' THEN NULL ELSE 800 END, CASE WHEN $2 = 'reservada' THEN NULL ELSE 600 END,
             CASE WHEN $2 = 'reservada' THEN NULL ELSE $3 END, CASE WHEN $2 = 'reservada' THEN now() + interval '1 minute' END) RETURNING id`,
    [dono, estado, sha(`f-${uniq()}`)]))[0]!.id;
}
const aceitar = async (c: Conta, versao = VER): Promise<void> => { expect((await R('consentimento_registrar', c.hash, { tipo: 'ia', versao, acao: 'aceitou' })).status).toBe(201); };
const canal = (ligado: boolean, estado = 'ok', aberto = 'NULL'): Promise<unknown> => adm.query(`UPDATE balcao.canal SET ligado = $1, estado = $2, falhas = 0, aberto_ate = ${aberto}, erro_codigo = NULL WHERE nome = 'ia'`, [ligado, estado]);
const config = (chave: string, v: number): Promise<unknown> => adm.query(`UPDATE balcao.config SET valor = to_jsonb($2::int) WHERE chave = $1`, [chave, v]);
const reservar = (c: Conta, fotoId: string, tipo = 'anuncio', cli = bff[0] as pg.Client): Promise<Resp> => rpc(cli, 'ia_reservar', c.hash, { tipo, foto_id: fotoId, consentimento_versao: VER });
const SUG = { tipo: 'moeda', titulo: '1 Real 1994 Brasil', campos: { pais: 'Brasil', denominacao: '1 Real', ano: 1994 }, conservacao: 'MBC', pecas: [] };
const meiaNoite = async (): Promise<string> => (await q<{ t: string }>(`SELECT to_char(((date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS t`))[0]!.t;

/** Conta com consentimento, foto processada e uma reserva concluída "ok" com a sugestão. */
async function usoOk(c: Conta, fotoId: string): Promise<void> {
  const r = await reservar(c, fotoId);
  expect(r.status, JSON.stringify(r.corpo)).toBe(200);
  expect((await R('ia_concluir', c.hash, { reserva_id: r.corpo.reserva_id, resultado: 'ok', sugestao: SUG })).status).toBe(200);
}
/** Rascunho completo com duas fotos vinculadas (anverso e reverso). */
async function rascunho(c: Conta, fotos: string[]): Promise<{ id: string; versao: number }> {
  const a = await R('anuncio_criar', c.hash, { tipo: 'moeda', categoria: 'peca_avulsa', titulo: '1 Real 1994', descricao: 'Moeda ficticia de teste com descricao',
    campos_dominio: { pais: 'Brasil', denominacao: '1 Real', ano: 1995 } });
  expect(a.status, JSON.stringify(a.corpo)).toBe(201);
  const e = await R('anuncio_editar', c.hash, { id: a.corpo.id, versao: a.corpo.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: fotos[0], papel: 'anverso', ordem: 0, alt: 'a' }, { id: fotos[1], papel: 'reverso', ordem: 1, alt: 'r' }] });
  expect(e.status, JSON.stringify(e.corpo)).toBe(200);
  return { id: a.corpo.id as string, versao: e.corpo.versao as number };
}

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0241');
  const l = await abrirLogins(adm, banco, 'service_role', 8);
  bff = l.clientes;
  fecharBff = l.fechar;
  await canal(true);
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('0240: estrutura', () => {
  it('tabelas novas com RLS forçada e sem acesso da API; config com faixa; canal ia sem AGUARDANDO_CREDENCIAL; nunca uma coluna de imagem', async () => {
    for (const t of ['uso_ia', 'sugestao_ia', 'conferencia_ia']) {
      const x = (await q(`SELECT c.relrowsecurity AS r, c.relforcerowsecurity AS f, has_table_privilege('service_role', c.oid, 'SELECT') AS sr FROM pg_class c WHERE c.oid = $1::regclass`, [`balcao.${t}`]))[0]!;
      expect(x).toEqual({ r: true, f: true, sr: false });
    }
    expect(await n(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'balcao' AND table_name IN ('uso_ia','sugestao_ia','conferencia_ia') AND data_type = 'bytea'`)).toBe(0);
    expect((await q(`SELECT chave, valor FROM balcao.config WHERE chave LIKE 'ia_%' ORDER BY 1`))).toEqual([{ chave: 'ia_falhas_dia_conta', valor: 20 }, { chave: 'ia_limite_dia_conta', valor: 10 }, { chave: 'ia_teto_dia', valor: 200 }]);
    expect((await q<{ v: boolean }>(`SELECT interno.config_valida('ia_falhas_dia_conta', '0') AS v`))[0]!.v).toBe(false);
    expect((await q<{ v: boolean }>(`SELECT interno.config_valida('ia_limite_dia_conta', '0') AS v`))[0]!.v).toBe(false);
    expect((await q<{ v: boolean }>(`SELECT interno.config_valida('ia_teto_dia', '0') AS v`))[0]!.v).toBe(true);
    expect((await q<{ v: boolean }>(`SELECT interno.config_valida('ia_teto_dia', '100001') AS v`))[0]!.v).toBe(false);
  });
});

describe('reserva (A52, A58, A59)', () => {
  it('sem consentimento = 409; versão diferente = 409; revogar faz pedir de novo; foto alheia ou não processada = 404', async () => {
    const A = await mkConta(); const B = await mkConta();
    const f = await foto(A.id);
    expect((await reservar(A, f)).corpo.codigo).toBe('CONSENTIMENTO_NECESSARIO');
    expect((await reservar(A, f)).status).toBe(409);
    await aceitar(A, 'ia-versao-antiga');
    expect((await reservar(A, f)).corpo.codigo).toBe('CONSENTIMENTO_NECESSARIO');
    await aceitar(A);
    expect((await reservar(A, f)).status).toBe(200);
    expect((await R('consentimento_registrar', A.hash, { tipo: 'ia', versao: VER, acao: 'revogou' })).status).toBe(201);
    expect((await reservar(A, f)).corpo.codigo).toBe('CONSENTIMENTO_NECESSARIO');
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito = 'revogou:ia'`, [A.id])).toBe(1);
    await aceitar(A);
    expect((await reservar(A, f, 'busca')).status).toBe(200);
    await aceitar(B);
    const neg = await n(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'ia_reservar'`);
    expect((await reservar(B, f)).status).toBe(404);
    expect(await n(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'ia_reservar'`)).toBe(neg + 1);
    expect((await reservar(A, await foto(A.id, 'reservada'))).status).toBe(404);
    expect((await reservar(A, crypto.randomUUID())).status).toBe(404);
    // validação
    expect((await R('ia_reservar', A.hash, { tipo: 'anuncio', foto_id: f, consentimento_versao: VER, extra: 1 })).status).toBe(400);
    expect((await R('ia_reservar', A.hash, { tipo: 'outro', foto_id: f, consentimento_versao: VER })).status).toBe(400);
    expect((await R('ia_reservar', null, { tipo: 'anuncio', foto_id: f, consentimento_versao: VER })).status).toBe(401);
  });

  it('conta suspensa ou banida não usa a IA de anúncio; canal desligado ou com circuito aberto = indisponível (sem contar)', async () => {
    const S = await mkConta(); const X = await mkConta();
    await aceitar(S); await aceitar(X);
    const fs = await foto(S.id); const fx = await foto(X.id);
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [S.id]);
    await adm.query(`UPDATE balcao.conta SET estado = 'banida' WHERE id = $1`, [X.id]);
    expect((await reservar(S, fs)).corpo.codigo).toBe('CONTA_SUSPENSA');
    expect((await reservar(X, fx)).corpo.codigo).toBe('CONTA_BANIDA');
    const A = await mkConta(); await aceitar(A); const f = await foto(A.id);
    await canal(false, 'desligado');
    expect((await reservar(A, f)).corpo).toMatchObject({ disponivel: false });
    await canal(true, 'degradado', `now() + interval '10 minutes'`);
    expect((await reservar(A, f)).corpo).toMatchObject({ disponivel: false });
    await canal(true, 'degradado', `now() - interval '1 second'`);   // circuito vencido: tenta
    expect((await reservar(A, f)).corpo).toMatchObject({ disponivel: true });
    await canal(true);
    expect(await n(`SELECT count(*) AS n FROM balcao.uso_ia WHERE conta_id = $1`, [A.id])).toBe(1);
  });

  it('limite de 10 por conta (11º = 429 até a meia-noite de Brasília); falha não conta; corrida de 16 pedidos não passa de 10', async () => {
    const A = await mkConta(); await aceitar(A); const f = await foto(A.id);
    for (let i = 0; i < 3; i++) {
      const r = await reservar(A, f);
      expect((await R('ia_concluir', A.hash, { reserva_id: r.corpo.reserva_id, resultado: 'falhou', falha_tecnica: false })).corpo.usos_restantes).toBe(10);
    }
    const res = await Promise.all(Array.from({ length: 16 }, (_, i) => reservar(A, f, 'busca', bff[i % bff.length] as pg.Client)));
    expect(res.filter((r) => r.status === 200 && r.corpo.disponivel === true)).toHaveLength(10);
    const neg = res.filter((r) => r.status === 429);
    expect(neg).toHaveLength(6);
    expect(neg[0]!.corpo).toMatchObject({ codigo: 'LIMITE_ATINGIDO', limite: 'conta', tentar_em: await meiaNoite() });
    expect(neg[0]!.corpo.retry_after).toBeGreaterThan(0);
    // reserva abandonada há mais de 2 min deixa de contar
    await adm.query(`UPDATE balcao.uso_ia SET criado_em = criado_em - interval '3 minutes' WHERE conta_id = $1 AND estado = 'reservado'`, [A.id]);
    expect((await reservar(A, f)).status).toBe(200);
    // virou o dia: libera
    await adm.query(`UPDATE balcao.uso_ia SET dia = dia - 1 WHERE conta_id = $1`, [A.id]);
    expect((await reservar(A, f)).corpo.usos_restantes).toBe(9);
  });

  it('teto global do dia (configurável) com corrida entre contas; contador da cota "ia" no admin', async () => {
    await adm.query(`UPDATE balcao.uso_ia SET dia = dia - 1`);
    await config('ia_teto_dia', 5);
    const contas = await Promise.all(Array.from({ length: 8 }, () => mkConta()));
    const fotos: string[] = [];
    for (const c of contas) { await aceitar(c); fotos.push(await foto(c.id)); }
    const res = await Promise.all(contas.map((c, i) => reservar(c, fotos[i]!, 'anuncio', bff[i % bff.length] as pg.Client)));
    expect(res.filter((r) => r.status === 200)).toHaveLength(5);
    expect(res.filter((r) => r.status === 429).every((r) => r.corpo.limite === 'global')).toBe(true);
    const cota = (await q(`SELECT usado, teto, fonte FROM balcao.cota WHERE recurso = 'ia'`))[0]!;
    expect(cota).toEqual({ usado: '5', teto: '5', fonte: 'uso_ia' });
    expect((await q<{ e: string }>(`SELECT interno.cota_estado('ia') AS e`))[0]!.e).toBe('bloqueio');
    await config('ia_teto_dia', 200);
  });
  it('0241: 20 falhas por conta (21ª = 429); falhas contam no teto global; "nao_enviado" não conta em nada', async () => {
    await adm.query(`UPDATE balcao.uso_ia SET dia = dia - 1`);
    const usado = async (): Promise<number> => Number((await q(`SELECT usado FROM balcao.cota WHERE recurso = 'ia'`))[0]!.usado);
    const A = await mkConta(); await aceitar(A); const f = await foto(A.id);
    // não chegou à IA (sem chave, foto com metadados): nem limite da conta, nem teto global, nem circuito
    for (let i = 0; i < 25; i++) {
      const r = await reservar(A, f);
      expect(r.status).toBe(200);
      expect((await R('ia_concluir', A.hash, { reserva_id: r.corpo.reserva_id, resultado: 'nao_enviado' })).corpo).toEqual({ estado: 'nao_enviado', usos_restantes: 10 });
    }
    expect(await usado()).toBe(0);
    expect((await q(`SELECT falhas FROM balcao.canal WHERE nome = 'ia'`))[0]!.falhas).toBe(0);
    const x = await reservar(A, f);
    expect((await R('ia_concluir', A.hash, { reserva_id: x.corpo.reserva_id, resultado: 'nao_enviado', falha_tecnica: true })).status).toBe(400);
    await R('ia_concluir', A.hash, { reserva_id: x.corpo.reserva_id, resultado: 'nao_enviado' });
    // chegou à IA e falhou (ex.: foto lisa, resposta inválida): conta no teto global e no limite de falhas da conta
    for (let i = 0; i < 20; i++) {
      const r = await reservar(A, f, i % 2 ? 'busca' : 'anuncio');
      expect(r.status, `falha ${i + 1}`).toBe(200);
      expect((await R('ia_concluir', A.hash, { reserva_id: r.corpo.reserva_id, resultado: 'falhou', falha_tecnica: false })).corpo.usos_restantes).toBe(10);
    }
    expect(await usado()).toBe(20);
    expect((await q(`SELECT falhas, estado FROM balcao.canal WHERE nome = 'ia'`))[0]).toEqual({ falhas: 0, estado: 'ok' });   // resposta inválida não abre o circuito
    const r21 = await reservar(A, f);
    expect([r21.status, r21.corpo.codigo, r21.corpo.limite, r21.corpo.tentar_em]).toEqual([429, 'LIMITE_ATINGIDO', 'conta', await meiaNoite()]);
    expect((await reservar(A, f, 'busca')).status).toBe(429);
    // teto global: 20 falhas de A + 1 reserva de B = 21
    await config('ia_teto_dia', 21);
    const B = await mkConta(); await aceitar(B);
    expect((await reservar(B, await foto(B.id))).status).toBe(200);
    const C = await mkConta(); await aceitar(C);
    const rc = await reservar(C, await foto(C.id));
    expect([rc.status, rc.corpo.limite]).toEqual([429, 'global']);
    await config('ia_teto_dia', 200);
    await config('ia_falhas_dia_conta', 25);   // configurável
    expect((await reservar(A, f)).status).toBe(200);
    await config('ia_falhas_dia_conta', 20);
  });
});

describe('conclusão, conferência e envio (A55, A62)', () => {
  it('ok grava a sugestão da foto; falha técnica 5 vezes abre o circuito; concluir duas vezes = 409; reserva alheia = 404', async () => {
    const A = await mkConta(); const B = await mkConta(); await aceitar(A); const f = await foto(A.id);
    await usoOk(A, f);
    expect((await q(`SELECT sugestao FROM balcao.sugestao_ia WHERE foto_id = $1`, [f]))[0]!.sugestao).toEqual(SUG);
    const r = await reservar(A, f);
    expect((await R('ia_concluir', B.hash, { reserva_id: r.corpo.reserva_id, resultado: 'falhou' })).status).toBe(404);
    expect((await R('ia_concluir', A.hash, { reserva_id: r.corpo.reserva_id, resultado: 'falhou', sugestao: SUG })).status).toBe(400);
    expect((await R('ia_concluir', A.hash, { reserva_id: r.corpo.reserva_id, resultado: 'ok', sugestao: { ...SUG, preco: 10 } })).status).toBe(400);
    expect((await R('ia_concluir', A.hash, { reserva_id: r.corpo.reserva_id, resultado: 'falhou', falha_tecnica: true })).status).toBe(200);
    expect((await R('ia_concluir', A.hash, { reserva_id: r.corpo.reserva_id, resultado: 'ok', sugestao: SUG })).status).toBe(409);
    for (let i = 0; i < 4; i++) {
      const x = await reservar(A, f);
      await R('ia_concluir', A.hash, { reserva_id: x.corpo.reserva_id, resultado: 'falhou', falha_tecnica: true });
    }
    expect((await q(`SELECT estado, erro_codigo FROM balcao.canal WHERE nome = 'ia'`))[0]).toEqual({ estado: 'degradado', erro_codigo: 'IA_FALHAS' });
    expect((await reservar(A, f)).corpo).toMatchObject({ disponivel: false });
    await canal(true);
  });

  it('enviar com sugestão não conferida = 422 conferencia_ia; conferir libera; moderação vê campos e o que foi alterado; sugestão nova pede de novo', async () => {
    const A = await mkConta(); await aceitar(A);
    const mod = await mkConta();
    await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [mod.id]);
    const f1 = await foto(A.id); const f2 = await foto(A.id);
    await usoOk(A, f1);
    const a = await rascunho(A, [f1, f2]);
    const env = await R('anuncio_acao', A.hash, { id: a.id, acao: 'enviar', versao: a.versao });
    expect([env.status, env.corpo.codigo]).toEqual([422, 'VALIDACAO_INCOMPLETA']);
    expect(Object.keys(env.corpo.campos)).toEqual(['conferencia_ia']);
    expect((await q<{ v: boolean }>(`SELECT interno.anuncio_valido($1) AS v`, [a.id]))[0]!.v).toBe(false);
    // conferência: dono, versão e campos da lista
    const outro = await mkConta();
    expect((await R('ia_conferir', outro.hash, { id: a.id, campos: ['titulo'], conferido: true, versao: a.versao })).status).toBe(404);
    expect((await R('ia_conferir', A.hash, { id: a.id, campos: ['preco'], conferido: true, versao: a.versao })).status).toBe(400);
    expect((await R('ia_conferir', A.hash, { id: a.id, campos: ['titulo'], conferido: false, versao: a.versao })).status).toBe(400);
    expect((await R('ia_conferir', A.hash, { id: a.id, campos: ['titulo'], conferido: true, versao: a.versao + 1 })).corpo.codigo).toBe('VERSAO_ALTERADA');
    // 0241: a lista vem da sugestão guardada; a da tela não escolhe (campos [] registra todos os campos não vazios da sugestão)
    const c = await R('ia_conferir', A.hash, { id: a.id, campos: [], conferido: true, versao: a.versao });
    expect([c.status, c.corpo]).toEqual([200, { aceito: true }]);
    expect((await q(`SELECT origem, versao FROM balcao.anuncio WHERE id = $1`, [a.id]))[0]).toEqual({ origem: 'ia', versao: a.versao });
    const ok = await R('anuncio_acao', A.hash, { id: a.id, acao: 'enviar', versao: a.versao });
    expect(ok.status, JSON.stringify(ok.corpo)).toBe(200);
    const d = await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: a.id });
    expect(d.status).toBe(200);
    expect(d.corpo.ia.campos).toEqual([
      { campo: 'tipo', sugerido: 'moeda', alterado: false },
      { campo: 'titulo', sugerido: '1 Real 1994 Brasil', alterado: true },
      { campo: 'pais', sugerido: 'Brasil', alterado: false },
      { campo: 'denominacao', sugerido: '1 Real', alterado: false },
      { campo: 'ano', sugerido: '1994', alterado: true },
      { campo: 'conservacao', sugerido: 'MBC', alterado: true }
    ]);
    expect(d.corpo.ia.conferido_em).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    // anúncio sem IA: null
    const B = await mkConta(); const b = await rascunho(B, [await foto(B.id), await foto(B.id)]);
    expect((await R('anuncio_acao', B.hash, { id: b.id, acao: 'enviar', versao: b.versao })).status).toBe(200);
    expect((await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: b.id })).corpo.ia).toBeNull();
    // nova sugestão depois da conferência: precisa conferir de novo
    const A2 = await rascunho(A, [await foto(A.id), await foto(A.id)]);
    const fs2 = (await q<{ id: string }>(`SELECT id FROM balcao.foto WHERE anuncio_id = $1 ORDER BY ordem`, [A2.id])).map((x) => x.id);
    expect((await R('ia_conferir', A.hash, { id: A2.id, campos: ['titulo'], conferido: true, versao: A2.versao })).status).toBe(404);   // sem sugestão
    await usoOk(A, fs2[0]!);
    expect((await R('ia_conferir', A.hash, { id: A2.id, campos: ['titulo'], conferido: true, versao: A2.versao })).status).toBe(200);
    await adm.query(`UPDATE balcao.conferencia_ia SET conferido_em = conferido_em - interval '1 minute' WHERE anuncio_id = $1`, [A2.id]);
    await usoOk(A, fs2[1]!);
    expect((await R('anuncio_acao', A.hash, { id: A2.id, acao: 'enviar', versao: A2.versao })).status).toBe(422);
  });
});

describe('retenção e exclusão (A58 30 dias, A36)', () => {
  it('retenção apaga uso e sugestão com mais de 30 dias e a conferência do anúncio já limpo; o resto fica', async () => {
    const A = await mkConta(); await aceitar(A); const f = await foto(A.id);
    await usoOk(A, f); await usoOk(A, f);
    await adm.query(`UPDATE balcao.uso_ia SET criado_em = now() - interval '31 days' WHERE id = (SELECT id FROM balcao.uso_ia WHERE conta_id = $1 ORDER BY criado_em LIMIT 1)`, [A.id]);
    await adm.query(`UPDATE balcao.sugestao_ia SET criado_em = now() - interval '31 days' WHERE id = (SELECT id FROM balcao.sugestao_ia WHERE conta_id = $1 ORDER BY criado_em LIMIT 1)`, [A.id]);
    const ret = (await q<{ r: Record<string, number> }>(`SELECT interno.retencao_executar() AS r`))[0]!.r;
    expect(ret.uso_ia).toBeGreaterThanOrEqual(1);
    expect(ret.sugestao_ia).toBeGreaterThanOrEqual(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.uso_ia WHERE conta_id = $1`, [A.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.sugestao_ia WHERE conta_id = $1`, [A.id])).toBe(1);
    // foto apagada leva a sugestão junto
    await adm.query(`DELETE FROM balcao.foto WHERE id = $1`, [f]);
    expect(await n(`SELECT count(*) AS n FROM balcao.sugestao_ia WHERE conta_id = $1`, [A.id])).toBe(0);
  });

  it('exclusão da conta apaga uso, sugestão e conferência; a varredura confere as tabelas novas', async () => {
    const D = await mkConta(); await aceitar(D);
    const f1 = await foto(D.id); const f2 = await foto(D.id);
    await usoOk(D, f1);
    const a = await rascunho(D, [f1, f2]);
    expect((await R('ia_conferir', D.hash, { id: a.id, campos: ['titulo'], conferido: true, versao: a.versao })).status).toBe(200);
    await adm.query(`UPDATE balcao.sessao SET reautenticada_em = now() WHERE token_hash = $1`, [D.hash]);
    expect((await R('exclusao_pedir', D.hash)).status).toBe(200);
    await adm.query(`UPDATE balcao.pedido_exclusao SET executar_em = now() - interval '1 second' WHERE conta_id = $1`, [D.id]);
    const tick = async (): Promise<void> => {
      await adm.query(`UPDATE balcao.pedido_exclusao SET proxima_tentativa_em = now() - interval '1 second' WHERE conta_id = $1 AND estado <> 'concluido'`, [D.id]);
      await (bff[0] as pg.Client).query(`SELECT api.tick_interno($1::jsonb, '{"lote":5}'::jsonb)`, [JSON.stringify(ctxDe())]);
    };
    await tick();
    await adm.query(`UPDATE balcao.supressao SET exportado_em = now() WHERE referencia = $1 AND exportado_em IS NULL`, [D.id]);
    await tick();
    expect(await n(`SELECT count(*) AS n FROM balcao.uso_ia WHERE conta_id = $1`, [D.id])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.sugestao_ia WHERE conta_id = $1`, [D.id])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.conferencia_ia WHERE anuncio_id = $1`, [a.id])).toBe(0);
    // varredura: uma linha que reaparecesse impede a conclusão
    await adm.query(`INSERT INTO balcao.outbox (canal, tipo, chave_dedupe, alvo_id, estado, encerrada_em) VALUES ('interno', 'apagar_auth', $1, $2, 'concluida', now()) ON CONFLICT (chave_dedupe) DO UPDATE SET estado = 'concluida', encerrada_em = now(), executor = NULL, trava_ate = NULL`, [`excl-auth:${D.id}`, D.id]);
    await adm.query(`DELETE FROM balcao.foto WHERE dono_id = $1 AND estado = 'apagar'`, [D.id]);
    await adm.query(`INSERT INTO balcao.uso_ia (conta_id, dia, tipo, estado, concluido_em) VALUES ($1, current_date, 'busca', 'ok', now())`, [D.id]);
    await adm.query(`UPDATE balcao.pedido_exclusao SET etapa = 'varredura' WHERE conta_id = $1`, [D.id]);
    await tick();
    expect((await q(`SELECT erro_codigo FROM balcao.pedido_exclusao WHERE conta_id = $1`, [D.id]))[0]!.erro_codigo).toBe('RESIDUO');
    for (let i = 0; i < 3; i++) await tick();
    expect((await q(`SELECT estado FROM balcao.pedido_exclusao WHERE conta_id = $1`, [D.id]))[0]!.estado).toBe('concluido');
    expect(await n(`SELECT count(*) AS n FROM balcao.uso_ia WHERE conta_id = $1`, [D.id])).toBe(0);
  });
});
