import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/**
 * L6B1 (0150): exportação (A35) e exclusão da conta (A36). Banco real, relógio mexido reescrevendo datas, duas conexões em corrida,
 * falha simulada em cada etapa por gatilho de teste (nenhum gancho de teste existe no código de produção).
 */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
const TEL = '5511987650001';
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
const RI = (fn: string, dados: unknown = {}): Promise<Resp> => rpcI(bff[0] as pg.Client, fn, dados);

interface Conta { id: string; hash: string }
async function mkConta(reauth = false, nome = 'Pessoa Ficticia'): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, $3, 'SP', 'ativa')`, [id, sha(`e-${uniq()}`), nome]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', ${reauth ? 'now()' : 'NULL'})`, [hash, id]);
  return { id, hash };
}
async function anuncio(dono: string, estado = 'ativo', titulo = 'Moeda de Beltrano'): Promise<string> {
  return (await q<{ id: string }>(
    `INSERT INTO balcao.anuncio (dono_id, estado, tipo, categoria, titulo, descricao, preco_centavos, aprovado_em, vendido_em, enviado_em)
     VALUES ($1, $2::text, 'moeda', 'peca_avulsa', $3, $4, 15000, CASE WHEN $2::text IN ('ativo','pausado','vendido') THEN now() END,
             CASE WHEN $2::text = 'vendido' THEN now() END, CASE WHEN $2::text = 'pendente' THEN now() END) RETURNING id`, [dono, estado, titulo, `Descricao de ${titulo}`]))[0]!.id;
}
async function foto(dono: string, anuncioId: string | null): Promise<string> {
  return (await q<{ id: string }>(
    `INSERT INTO balcao.foto (dono_id, anuncio_id, papel, ordem, estado, bytes, largura, altura, sha256)
     VALUES ($1, $2, CASE WHEN $2::uuid IS NULL THEN NULL ELSE 'anverso' END, CASE WHEN $2::uuid IS NULL THEN NULL ELSE 0 END, CASE WHEN $2::uuid IS NULL THEN 'privada' ELSE 'vinculada' END, 1000, 800, 600, $3) RETURNING id`,
    [dono, anuncioId, sha(`f-${uniq()}`)]))[0]!.id;
}
const contato = async (c: string, hab: boolean, tel = TEL): Promise<void> => {
  await adm.query(`INSERT INTO balcao.contato (conta_id, cifra, nonce, chave_versao, telefone_hmac, hmac_versao, habilitado_em) VALUES ($1, $2, $3, 1, $4, 1, ${hab ? 'now()' : 'NULL'})`,
    [c, Buffer.from(`cifra:${tel}:preenchimento`), crypto.randomBytes(12), sha(`tel-${uniq()}`)]);
};
const visivel = async (id: string): Promise<boolean> => (await q<{ v: boolean }>(`SELECT interno.anuncio_publico($1) AS v`, [id]))[0]!.v;
const pedidoDe = async (c: string): Promise<Record<string, any>> => (await q(`SELECT * FROM balcao.pedido_exclusao WHERE conta_id = $1`, [c]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
const estadoAnuncio = async (id: string): Promise<string> => (await q<{ estado: string }>(`SELECT estado FROM balcao.anuncio WHERE id = $1`, [id]))[0]!.estado;
async function tick(c: pg.Client = bff[0] as pg.Client, lote = 5): Promise<Resp> { return rpcI(c, 'tick_interno', { lote }); }
async function reaut(c: Conta): Promise<void> { await adm.query(`UPDATE balcao.sessao SET reautenticada_em = now() WHERE token_hash = $1`, [c.hash]); }

interface Cenario { agulhas: string[]; D: Conta; B: Conta; adAtivo: string; adVendido: string; adPendente: string; fotos: string[]; adB: string }
/** Conta D cheia de dados pessoais plantados em claro (para a varredura achar o que sobrar) e a conta B, que não pode ser afetada. */
async function cenario(): Promise<Cenario> {
  const tag = crypto.randomBytes(4).toString('hex');
  const EMAIL = `fulana.${tag}@exemplo.invalid`; const TEL = `55119${Math.floor(10000000 + Math.random() * 89999999)}`; const NOME = `Fulana Teste ${tag}`; const CIDADE = `Cidadeteste${tag}`;
  const D = await mkConta(true, NOME);
  const B = await mkConta(true, 'Beltrano Ficticio');
  await adm.query(`UPDATE balcao.conta SET cidade = $2 WHERE id = $1`, [D.id, CIDADE]);
  await adm.query(`INSERT INTO balcao.conta_email (conta_id, email_cifrado, nonce, chave_versao) VALUES ($1, $2, $3, 1)`, [D.id, Buffer.from(EMAIL), crypto.randomBytes(12)]);
  await contato(D.id, true, TEL);
  const adAtivo = await anuncio(D.id, 'ativo', `Moeda de ${NOME}`);
  const adVendido = await anuncio(D.id, 'vendido', `Cedula de ${NOME}`);
  const adPendente = await anuncio(D.id, 'pendente', `Selo de ${NOME}`);
  const adB = await anuncio(B.id, 'ativo');
  const adB2 = await anuncio(B.id, 'vendido');
  const fotos = [await foto(D.id, adAtivo), await foto(D.id, adVendido), await foto(D.id, null)];
  await adm.query(`INSERT INTO balcao.favorito (conta_id, anuncio_id) VALUES ($1, $2)`, [D.id, adB]);
  await adm.query(`INSERT INTO balcao.interesse (conta_id, anuncio_id) VALUES ($1, $2)`, [D.id, adB]);
  await adm.query(`INSERT INTO balcao.bloqueio (bloqueador_id, bloqueado_id) VALUES ($1, $2), ($2, $1)`, [D.id, B.id]);
  await adm.query(`INSERT INTO balcao.notificacao (conta_id, tipo, dados, chave_dedupe) VALUES ($1, 'aviso_teste', $2::jsonb, $3)`, [D.id, JSON.stringify({ email: EMAIL }), `nt-${uniq()}`]);
  await adm.query(`INSERT INTO balcao.consentimento (conta_id, tipo, versao, acao) VALUES ($1, 'termos', 'v1', 'aceitou'), ($1, 'contato', 'v1', 'aceitou')`, [D.id]);
  await adm.query(`INSERT INTO balcao.idempotencia (conta_id, rota, chave, corpo_hash, resposta, expira_em) VALUES ($1, 'teste', $2, $3, '{}'::jsonb, now() + interval '1 day')`, [D.id, crypto.randomUUID(), sha('x')]);
  const n1 = (await q<{ id: string }>(`INSERT INTO balcao.negociacao (anuncio_id, vendedor_id, comprador_id, valor_declarado, dados_comparacao, estado, confirmada_em)
    VALUES ($1, $2, $3, 12000, $4::jsonb, 'confirmada', now()) RETURNING id`, [adVendido, D.id, B.id, JSON.stringify({ obs: NOME })]))[0]!.id;
  const n2 = (await q<{ id: string }>(`INSERT INTO balcao.negociacao (anuncio_id, vendedor_id, comprador_id, valor_declarado, estado, confirmada_em)
    VALUES ($1, $2, $3, 9000, 'confirmada', now()) RETURNING id`, [adB2, B.id, D.id]))[0]!.id;
  await adm.query(`INSERT INTO balcao.avaliacao (negociacao_id, avaliador_id, avaliado_id, nota, comentario) VALUES ($1, $2, $3, 5, $4), ($5, $3, $2, 4, $6)`,
    [n1, D.id, B.id, `Otimo comprador, disse ${NOME}`, n2, `${NOME} entregou rapido`]);
  await adm.query(`INSERT INTO balcao.denuncia (denunciante_id, alvo_tipo, alvo_id, motivo, texto) VALUES ($1, 'anuncio', $2, 'abuso', $3)`, [D.id, adB, `Denuncia feita por ${NOME}`]);
  expect((await R('exportacao_criar', D.hash)).status).toBe(201);
  return { agulhas: [EMAIL, TEL, NOME, CIDADE], D, B, adAtivo, adVendido, adPendente, fotos, adB };
}

/** Procura os dados pessoais de teste (texto e bytes) em TODAS as tabelas do schema balcao. Devolve "tabela:linhas". */
async function varredura(agulhas: string[], extras: string[] = [], exceto: string[] = []): Promise<string[]> {
  const padroes = agulhas.flatMap((a) => [`%${a}%`, `%${Buffer.from(a).toString('hex')}%`]);
  const out: string[] = [];
  for (const t of (await q<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'balcao' ORDER BY 1`)).map((x) => x.tablename)) {
    const pad = exceto.includes(t) ? padroes : [...padroes, ...extras.map((e) => `%${e}%`)];
    const c = await n(`SELECT count(*) AS n FROM balcao."${t}" x WHERE x::text ILIKE ANY ($1::text[])`, [pad]);
    if (c > 0) out.push(`${t}:${c}`);
  }
  return out;
}

/** Faz o que o BFF e o Storage fariam: confere o diário, conclui o job de Auth e apaga as fotos da fila. */
async function satisfazerExternos(D: Conta, opcoes: { diario?: boolean; auth?: boolean; storage?: boolean } = {}): Promise<void> {
  const { diario = true, auth = true, storage = true } = opcoes;
  if (diario) await adm.query(`UPDATE balcao.supressao SET exportado_em = now() WHERE referencia = $1 AND exportado_em IS NULL`, [D.id]);
  if (auth) {
    const r = await RI('outbox_reservar', { executor: 'teste-auth', limite: 5 });
    for (const j of r.corpo.itens as { id: number; tipo: string; alvo_id: string }[]) {
      if (j.tipo === 'apagar_auth') expect((await RI('outbox_concluir', { id: j.id, executor: 'teste-auth' })).status).toBe(200);
      else await RI('outbox_falhar', { id: j.id, executor: 'teste-auth', codigo: 'NAO_MEU' });
    }
  }
  if (storage) await adm.query(`DELETE FROM balcao.foto WHERE dono_id = $1 AND estado = 'apagar'`, [D.id]);
}
const liberar = (D: Conta): Promise<unknown> => adm.query(`UPDATE balcao.pedido_exclusao SET proxima_tentativa_em = now() - interval '1 second' WHERE conta_id = $1 AND estado <> 'concluido'`, [D.id]);
const passarCarencia = (D: Conta): Promise<unknown> => adm.query(`UPDATE balcao.pedido_exclusao SET executar_em = now() - interval '1 second' WHERE conta_id = $1`, [D.id]);

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  const l = await abrirLogins(adm, banco, 'service_role', 6);
  bff = l.clientes;
  fecharBff = l.fechar;
  await adm.query(`CREATE OR REPLACE FUNCTION public.t_falha() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha simulada'; END $$`);
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('exportação (A35)', () => {
  it('conteúdo só do dono; sem e-mail, telefone nem texto de terceiros; token só em hash; 24 h; uma por dia', async () => {
    const c = await cenario();   // já criou uma exportação de D (a primeira do dia)
    const A = await mkConta(false, 'Alfa Ficticia');
    await contato(A.id, true);
    await adm.query(`INSERT INTO balcao.conta_email (conta_id, email_cifrado, nonce, chave_versao) VALUES ($1, $2, $3, 1)`, [A.id, Buffer.from('alfa@exemplo.invalid'), crypto.randomBytes(12)]);
    const adA = await anuncio(A.id, 'ativo', 'Moeda da Alfa');
    await adm.query(`INSERT INTO balcao.interesse (conta_id, anuncio_id) VALUES ($1, $2)`, [A.id, c.adB]);
    await adm.query(`INSERT INTO balcao.consentimento (conta_id, tipo, versao, acao) VALUES ($1, 'privacidade', 'v2', 'aceitou')`, [A.id]);
    const neg = (await q<{ id: string }>(`INSERT INTO balcao.negociacao (anuncio_id, vendedor_id, comprador_id, estado, confirmada_em) VALUES ($1, $2, $3, 'confirmada', now()) RETURNING id`, [await anuncio(A.id, 'vendido', 'Moeda vendida da Alfa'), A.id, c.B.id]))[0]!.id;
    await adm.query(`INSERT INTO balcao.avaliacao (negociacao_id, avaliador_id, avaliado_id, nota, comentario) VALUES ($1, $2, $3, 3, 'Segredo do terceiro Beltrano')`, [neg, c.B.id, A.id]);
    const criado = await R('exportacao_criar', A.hash);
    expect(criado.status).toBe(201);
    const token = criado.corpo.token as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{32,128}$/);
    const lido = await R('exportacao_ler', A.hash, { token });
    expect(lido.status).toBe(200);
    const d = lido.corpo.dados;
    expect(Object.keys(d).sort()).toEqual(['album', 'alertas', 'anuncios', 'avaliacoes', 'consentimentos', 'facebook', 'ia', 'interesses', 'lista_espera', 'perfil', 'whatsapp']);
    expect(d.lista_espera).toBeNull();   // 0490: fora da lista de espera (o caso com dados está no m8)
    expect(d.album).toEqual([]);   // 0460: Meu Álbum vazio (o caso com dados está no m5)
    expect(d.ia).toEqual({ usos: [], sugestoes: [] });   // 0242: sem uso da IA, blocos vazios (o caso com dados está na integração)
    expect(d.perfil.id).toBe(A.id);
    expect(d.anuncios.map((x: { id: string }) => x.id)).toContain(adA);
    expect(d.anuncios.every((x: { id: string }) => x.id !== c.adAtivo)).toBe(true);
    expect(d.interesses).toHaveLength(1);
    expect(d.interesses[0].anuncio_codigo).toMatch(/^#NUM-\d+$/);   // 0161: formato do contrato (código, não id)
    expect(d.consentimentos.map((x: { tipo: string }) => x.tipo)).toEqual(['privacidade']);
    // 0161: avaliações feitas e recebidas numa lista só; a recebida sai sem o comentário (texto de terceiro)
    expect(d.avaliacoes).toHaveLength(1);
    expect(d.avaliacoes[0].comentario).toBeNull();
    expect(d.anuncios.find((x: { id: string }) => x.id === adA)).not.toHaveProperty('procedencia');
    const texto = JSON.stringify(lido.corpo);
    for (const proibido of ['alfa@exemplo', ...c.agulhas, 'Beltrano', 'Segredo do terceiro', 'cifra', 'telefone', 'Fulana']) expect(texto).not.toContain(proibido);
    // token só em hash
    const linha = (await q(`SELECT * FROM balcao.exportacao WHERE conta_id = $1`, [A.id]))[0]!;
    expect(linha.token_hash).toBe(sha(token));
    expect(JSON.stringify(linha)).not.toContain(token);
    // 24 h exatas
    expect((await q<{ s: number }>(`SELECT extract(epoch FROM expira_em - criada_em)::int AS s FROM balcao.exportacao WHERE conta_id = $1`, [A.id]))[0]!.s).toBe(86400);
    // uma por dia
    expect((await R('exportacao_criar', A.hash)).corpo.codigo).toBe('LIMITE_ATINGIDO');
    expect((await R('exportacao_criar', A.hash)).status).toBe(429);
    await adm.query(`UPDATE balcao.exportacao SET dia = dia - 1 WHERE conta_id = $1`, [A.id]);
    expect((await R('exportacao_criar', A.hash)).status).toBe(201);
  });

  it('negativos: token de outra conta, sem sessão, formato ruim, campo extra, vencido; depois do prazo o conteúdo some', async () => {
    const A = await mkConta(); const B = await mkConta();
    const token = (await R('exportacao_criar', A.hash)).corpo.token as string;
    expect((await R('exportacao_ler', B.hash, { token })).status).toBe(404);
    expect((await R('exportacao_ler', null, { token })).status).toBe(401);
    expect((await R('exportacao_ler', A.hash, { token: 'curto' })).status).toBe(400);
    expect((await R('exportacao_ler', A.hash, { token, extra: 1 })).status).toBe(400);
    expect((await R('exportacao_criar', A.hash, { extra: 1 })).status).toBe(400);
    expect((await R('exportacao_criar', null, {})).status).toBe(401);
    expect((await R('exportacao_ler', A.hash, { token: 'a'.repeat(40) })).status).toBe(404);
    expect((await R('exportacao_ler', A.hash, { token })).status).toBe(200);
    await adm.query(`UPDATE balcao.exportacao SET expira_em = now() - interval '1 second' WHERE conta_id = $1`, [A.id]);
    expect((await R('exportacao_ler', A.hash, { token })).status).toBe(404);
    expect((await R('exportacao_criar', A.hash)).status).toBe(429);   // vencida não libera outra no mesmo dia
  });
});

describe('exclusão: pedido, carência e cancelamento (A36)', () => {
  it('pedido exige reautenticação; pausa tudo com origem exclusao, bloqueia contato e publicação; repetir não muda o prazo', async () => {
    const c = await cenario();
    await adm.query(`UPDATE balcao.sessao SET reautenticada_em = NULL WHERE token_hash = $1`, [c.D.hash]);
    const sem = await R('exclusao_pedir', c.D.hash);
    expect([sem.status, sem.corpo.codigo]).toEqual([403, 'REAUTENTICACAO_INCOMPLETA']);
    expect(await n(`SELECT count(*) AS n FROM balcao.pedido_exclusao`)).toBe(0);
    expect((await R('exclusao_pedir', null)).status).toBe(401);
    expect((await R('exclusao_pedir', c.D.hash, { x: 1 })).status).toBe(400);
    await reaut(c.D);
    const p = await R('exclusao_pedir', c.D.hash);
    expect(p.status).toBe(200);
    expect(p.corpo.estado).toBe('carencia');
    expect((await q<{ d: number }>(`SELECT round(extract(epoch FROM executar_em - pedido_em) / 86400)::int AS d FROM balcao.pedido_exclusao WHERE conta_id = $1`, [c.D.id]))[0]!.d).toBe(7);
    expect(await estadoAnuncio(c.adAtivo)).toBe('pausado');
    for (const a of [c.adAtivo, c.adVendido, c.adPendente]) {
      expect(await visivel(a)).toBe(false);
      expect(await n(`SELECT count(*) AS n FROM balcao.pausa WHERE anuncio_id = $1 AND origem = 'exclusao' AND encerrada_em IS NULL`, [a])).toBe(1);
    }
    expect(await estadoAnuncio(c.adVendido)).toBe('vendido');
    expect(await visivel(c.adB)).toBe(true);
    expect((await q<{ h: boolean }>(`SELECT (interno.contato_ler($1) ->> 'habilitado')::boolean AS h`, [c.D.id]))[0]!.h).toBe(false);
    const bloq = await R('anuncio_criar', c.D.hash, { tipo: 'moeda', categoria: 'peca_avulsa' });
    expect([bloq.status, bloq.corpo.codigo]).toEqual([403, 'CONTA_EM_EXCLUSAO']);
    const rev = await R('contato_revelar', c.D.hash, { anuncio_id: c.adB });
    expect([rev.status, rev.corpo.codigo]).toEqual([403, 'CONTA_EM_EXCLUSAO']);
    expect((await R('exportacao_criar', c.D.hash)).status).toBe(429);   // exportar segue permitido (já tinha uma hoje)
    const dnv = await R('exclusao_pedir', c.D.hash);
    expect(dnv.corpo.executar_em).toBe(p.corpo.executar_em);
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito = 'pedida'`, [c.D.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'conta.exclusao_pedir' AND alvo_id = $1`, [c.D.id])).toBe(1);
  });

  it('carência configurável (1 a 30 dias)', async () => {
    await adm.query(`UPDATE balcao.parametro SET valor = 3 WHERE chave = 'exclusao_carencia_dias'`);
    const D = await mkConta(true);
    expect((await R('exclusao_pedir', D.hash)).status).toBe(200);
    expect((await q<{ d: number }>(`SELECT round(extract(epoch FROM executar_em - pedido_em) / 86400)::int AS d FROM balcao.pedido_exclusao WHERE conta_id = $1`, [D.id]))[0]!.d).toBe(3);
    await expect(adm.query(`UPDATE balcao.parametro SET valor = 0 WHERE chave = 'exclusao_carencia_dias'`)).rejects.toThrow();
    await expect(adm.query(`UPDATE balcao.parametro SET valor = 31 WHERE chave = 'exclusao_carencia_dias'`)).rejects.toThrow();
    await adm.query(`UPDATE balcao.parametro SET valor = 7 WHERE chave = 'exclusao_carencia_dias'`);
  });

  it('cancelar só desfaz a pausa de exclusão; pausa de dono/moderador continua; contato volta só se estava habilitado; dá para pedir de novo', async () => {
    const D = await mkConta(true);
    await contato(D.id, true);
    const a1 = await anuncio(D.id, 'ativo'); const a2 = await anuncio(D.id, 'pausado'); const a3 = await anuncio(D.id, 'pausado'); const a4 = await anuncio(D.id, 'vendido');
    await adm.query(`INSERT INTO balcao.pausa (anuncio_id, origem, motivo) VALUES ($1, 'dono', 'x'), ($2, 'moderador', 'y')`, [a2, a3]);
    expect((await R('exclusao_pedir', D.hash)).status).toBe(200);
    expect(await estadoAnuncio(a1)).toBe('pausado');
    expect(await n(`SELECT count(*) AS n FROM balcao.pausa WHERE origem = 'exclusao' AND encerrada_em IS NULL AND anuncio_id = ANY ($1::uuid[])`, [[a1, a2, a3, a4]])).toBe(4);
    expect((await R('exclusao_cancelar', D.hash)).status).toBe(204);
    expect(await estadoAnuncio(a1)).toBe('ativo');
    expect(await visivel(a1)).toBe(true);
    expect(await estadoAnuncio(a2)).toBe('pausado');
    expect(await estadoAnuncio(a3)).toBe('pausado');
    expect(await visivel(a4)).toBe(true);
    expect(await n(`SELECT count(*) AS n FROM balcao.pausa WHERE origem = 'dono' AND encerrada_em IS NULL AND anuncio_id = $1`, [a2])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.pausa WHERE origem = 'moderador' AND encerrada_em IS NULL AND anuncio_id = $1`, [a3])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.pausa WHERE origem = 'exclusao' AND encerrada_em IS NULL AND anuncio_id = ANY ($1::uuid[])`, [[a1, a2, a3, a4]])).toBe(0);
    expect((await q<{ h: boolean }>(`SELECT (interno.contato_ler($1) ->> 'habilitado')::boolean AS h`, [D.id]))[0]!.h).toBe(true);
    expect((await pedidoDe(D.id)).estado).toBe('cancelado');
    expect((await R('exclusao_cancelar', D.hash)).status).toBe(404);
    // contato que já estava desligado não é religado
    await adm.query(`UPDATE balcao.contato SET habilitado_em = NULL WHERE conta_id = $1`, [D.id]);
    expect((await R('exclusao_pedir', D.hash)).status).toBe(200);
    expect((await pedidoDe(D.id)).estado).toBe('pedido');
    expect((await R('exclusao_cancelar', D.hash)).status).toBe(204);
    expect((await q<{ h: boolean }>(`SELECT (interno.contato_ler($1) ->> 'habilitado')::boolean AS h`, [D.id]))[0]!.h).toBe(false);
    expect((await R('anuncio_criar', D.hash, { tipo: 'moeda', categoria: 'peca_avulsa' })).status).toBe(201);   // publicar volta a valer
  });

  it('negativos: cancelar sem pedido, cancelar com a execução em curso, sem sessão', async () => {
    const D = await mkConta(true);
    expect((await R('exclusao_cancelar', D.hash)).status).toBe(404);
    expect((await R('exclusao_cancelar', null)).status).toBe(401);
    expect((await R('exclusao_pedir', D.hash)).status).toBe(200);
    await adm.query(`UPDATE balcao.pedido_exclusao SET estado = 'apagando', iniciado_em = now(), etapa = 'diario' WHERE conta_id = $1`, [D.id]);
    const x = await R('exclusao_cancelar', D.hash);
    expect([x.status, x.corpo.codigo]).toEqual([409, 'EXCLUSAO_EXECUTANDO']);
    expect((await R('exclusao_pedir', D.hash)).corpo.codigo).toBe('EXCLUSAO_EXECUTANDO');
  });
});

describe('exclusão: execução em fases (plano 12)', () => {
  it('antes do prazo nada acontece; fase 1 não espera backup; fase 2 espera o diário; só conclui com Auth e Storage confirmados', async () => {
    const c = await cenario();
    expect((await varredura(c.agulhas)).length).toBeGreaterThan(5);   // sanidade: a varredura enxerga os dados plantados
    await R('exclusao_pedir', c.D.hash);
    await tick();
    expect((await pedidoDe(c.D.id)).estado).toBe('pedido');
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [c.D.id]))[0]!.estado).toBe('ativa');
    await passarCarencia(c.D);
    const t = await tick();
    expect(t.corpo.exclusoes_processadas).toBe(1);
    // fase 1: sem esperar nada
    expect((await q<{ estado: string; nome: string | null }>(`SELECT estado, nome FROM balcao.conta WHERE id = $1`, [c.D.id]))[0]).toEqual({ estado: 'excluindo', nome: null });
    for (const a of [c.adAtivo, c.adVendido, c.adPendente]) expect(await estadoAnuncio(a)).toBe('removido');
    expect(await n(`SELECT count(*) AS n FROM balcao.sessao WHERE conta_id = $1 AND revogada_em IS NULL`, [c.D.id])).toBe(0);
    expect((await R('exportacao_ler', c.D.hash, { token: 'a'.repeat(40) })).status).toBe(401);
    // fase 2 espera o diário
    let p = await pedidoDe(c.D.id);
    expect([p.estado, p.etapa, p.erro_codigo]).toEqual(['apagando', 'diario', 'AGUARDANDO_DIARIO']);
    expect(await n(`SELECT count(*) AS n FROM balcao.favorito WHERE conta_id = $1`, [c.D.id])).toBe(1);   // ainda não apagou nada da fase 2
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito = 'executada'`, [c.D.id])).toBe(1);
    // o backup confere o diário pela RPC (data no futuro é recusada)
    expect((await RI('supressoes_exportadas', { ate: new Date(Date.now() + 3_600_000).toISOString() })).status).toBe(400);
    expect((await RI('supressoes_exportadas', { ate: new Date(Date.now() - 1000).toISOString().replace(/\.\d+Z$/, '.000Z') })).status).toBe(200);
    await liberar(c.D); await tick();
    expect((await pedidoDe(c.D.id)).erro_codigo).toBe('AGUARDANDO_DIARIO');   // a supressão é mais nova que o instante conferido
    await satisfazerExternos(c.D, { auth: false, storage: false });
    await liberar(c.D); await tick();
    p = await pedidoDe(c.D.id);
    expect([p.estado, p.etapa, p.erro_codigo]).toEqual(['apagando', 'externo', 'AGUARDANDO_EXTERNO']);
    expect(p.etapas_feitas).toEqual(['fase1', 'diario', 'anuncios', 'dados']);
    expect((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.outbox WHERE tipo = 'apagar_auth' AND alvo_id = $1`, [c.D.id]))[0]!.n).toBe('1');
    // Auth confirmado, Storage ainda não: não conclui
    await satisfazerExternos(c.D, { diario: false, storage: false });
    await liberar(c.D); await tick();
    p = await pedidoDe(c.D.id);
    expect([p.estado, p.erro_codigo]).toEqual(['apagando', 'AGUARDANDO_EXTERNO']);
    expect(await n(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1 AND estado = 'apagar'`, [c.D.id])).toBe(3);
    await satisfazerExternos(c.D, { diario: false, auth: false });
    await liberar(c.D); await tick();
    p = await pedidoDe(c.D.id);
    expect([p.estado, p.etapa, p.erro_codigo]).toEqual(['concluido', 'concluido', null]);
    expect(p.etapas_feitas).toEqual(['fase1', 'diario', 'anuncios', 'dados', 'externo', 'varredura']);
    expect(p.concluido_em).not.toBeNull();
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [c.D.id]))[0]!.estado).toBe('excluida');
    // A36: nada de e-mail, telefone, nome ou cidade em NENHUMA tabela do schema balcao
    expect(await varredura(c.agulhas)).toEqual([]);
    // fotos: nenhum id de foto fora do diário de supressões
    expect(await varredura(c.agulhas, c.fotos, ['supressao'])).toEqual([]);
    // permanece só o pseudonimizado: a linha da conta (sem dado pessoal), anúncios sem conteúdo, avaliação sem autor, moderação
    const conta = (await q(`SELECT nome, uf, cidade, email_hmac FROM balcao.conta WHERE id = $1`, [c.D.id]))[0]!;
    expect(conta).toEqual({ nome: null, uf: null, cidade: null, email_hmac: null });
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio WHERE dono_id = $1 AND titulo IS NULL AND descricao IS NULL AND conteudo_apagado_em IS NOT NULL`, [c.D.id])).toBe(3);
    expect(await n(`SELECT count(*) AS n FROM balcao.avaliacao WHERE comentario IS NULL AND (avaliador_id IS NULL OR avaliado_id IS NULL)`)).toBe(2);
    expect(await n(`SELECT count(*) AS n FROM balcao.avaliacao WHERE avaliador_id = $1 OR avaliado_id = $1`, [c.D.id])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.negociacao WHERE vendedor_id = $1 OR comprador_id = $1`, [c.D.id])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.negociacao WHERE anuncio_id = $1 AND dados_comparacao IS NOT NULL`, [c.adVendido])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE alvo_id = $1`, [c.D.id])).toBeGreaterThanOrEqual(3);
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito = 'concluida'`, [c.D.id])).toBe(1);
    // a conta B continua inteira
    expect(await visivel(c.adB)).toBe(true);
    expect((await q<{ nome: string }>(`SELECT nome FROM balcao.conta WHERE id = $1`, [c.B.id]))[0]!.nome).toBe('Beltrano Ficticio');
    // concluído é final: repetir o tick não faz nada
    const antes = await q(`SELECT * FROM balcao.pedido_exclusao WHERE conta_id = $1`, [c.D.id]);
    await tick();
    expect(await q(`SELECT * FROM balcao.pedido_exclusao WHERE conta_id = $1`, [c.D.id])).toEqual(antes);
  });

  const falhas: { etapa: string; criar: string; remover: string }[] = [
    { etapa: 'fase1', criar: `CREATE TRIGGER t_falha BEFORE UPDATE ON balcao.conta FOR EACH ROW WHEN (NEW.estado = 'excluindo') EXECUTE FUNCTION public.t_falha()`, remover: `DROP TRIGGER t_falha ON balcao.conta` },
    { etapa: 'anuncios', criar: `CREATE TRIGGER t_falha BEFORE UPDATE ON balcao.foto FOR EACH ROW WHEN (NEW.estado = 'apagar') EXECUTE FUNCTION public.t_falha()`, remover: `DROP TRIGGER t_falha ON balcao.foto` },
    { etapa: 'dados', criar: `CREATE TRIGGER t_falha BEFORE DELETE ON balcao.favorito FOR EACH ROW EXECUTE FUNCTION public.t_falha()`, remover: `DROP TRIGGER t_falha ON balcao.favorito` },
    { etapa: 'externo', criar: `CREATE TRIGGER t_falha BEFORE INSERT ON balcao.outbox FOR EACH ROW WHEN (NEW.tipo = 'apagar_auth') EXECUTE FUNCTION public.t_falha()`, remover: `DROP TRIGGER t_falha ON balcao.outbox` },
    { etapa: 'varredura', criar: `CREATE TRIGGER t_falha BEFORE UPDATE ON balcao.conta FOR EACH ROW WHEN (NEW.estado = 'excluida') EXECUTE FUNCTION public.t_falha()`, remover: `DROP TRIGGER t_falha ON balcao.conta` }
  ];
  const ORDEM = ['fase1', 'diario', 'anuncios', 'dados', 'externo', 'varredura'];
  for (const f of falhas) {
    it(`falha simulada na etapa "${f.etapa}": não conclui, não perde o que já fez, retoma sem repetir nem pular`, async () => {
      const c = await cenario();
      await R('exclusao_pedir', c.D.hash);
      await passarCarencia(c.D);
      await adm.query(f.criar);
      let viu = false;
      try {
        for (let i = 0; i < 14; i++) {
          await tick(); await liberar(c.D);
          const p = await pedidoDe(c.D.id);
          if (!viu && p.erro_codigo === `FALHA_${f.etapa.toUpperCase()}`) {
            viu = true;
            expect(p.estado === 'concluido').toBe(false);
            expect(p.concluido_em).toBeNull();
            expect(p.etapas_feitas).toEqual(ORDEM.slice(0, ORDEM.indexOf(f.etapa)).filter(() => f.etapa !== 'fase1'));
            expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [c.D.id]))[0]!.estado).toBe(f.etapa === 'varredura' ? 'excluindo' : f.etapa === 'fase1' ? 'ativa' : 'excluindo');
            if (f.etapa === 'fase1') expect(await estadoAnuncio(c.adAtivo)).toBe('pausado');   // a fase 1 inteira foi desfeita
            await adm.query(f.remover);
          }
          await satisfazerExternos(c.D);
          if (p.estado === 'concluido') break;
        }
      } finally {
        await adm.query(f.remover).catch(() => {});
      }
      expect(viu).toBe(true);
      const p = await pedidoDe(c.D.id);
      expect(p.estado).toBe('concluido');
      expect(p.etapas_feitas).toEqual(ORDEM);   // sem repetir e sem pular
      expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito IN ('executada','concluida')`, [c.D.id])).toBe(2);
      expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE tipo = 'anuncio' AND efeito = 'conteudo_apagado' AND referencia = ANY ($1::text[])`, [[c.adAtivo, c.adVendido, c.adPendente]])).toBe(3);
      expect(await n(`SELECT count(*) AS n FROM balcao.outbox WHERE tipo = 'apagar_auth' AND alvo_id = $1`, [c.D.id])).toBe(1);
      expect(await varredura(c.agulhas)).toEqual([]);
    });
  }

  it('varredura que acha resíduo não conclui: volta para "anuncios", limpa e só então conclui', async () => {
    const c = await cenario();
    await R('exclusao_pedir', c.D.hash);
    await passarCarencia(c.D);
    await tick();
    await satisfazerExternos(c.D);
    await adm.query(`UPDATE balcao.pedido_exclusao SET etapa = 'varredura', etapas_feitas = ARRAY['fase1','diario','anuncios','dados','externo'], proxima_tentativa_em = now() - interval '1 second' WHERE conta_id = $1`, [c.D.id]);
    await adm.query(`UPDATE balcao.anuncio SET conteudo_apagado_em = NULL WHERE id = $1`, [c.adAtivo]).catch(() => {});
    await tick();
    const p = await pedidoDe(c.D.id);
    expect(p.estado).not.toBe('concluido');
    expect(p.erro_codigo).toBe('RESIDUO');
    expect(p.etapa).toBe('anuncios');
    for (let i = 0; i < 6 && (await pedidoDe(c.D.id)).estado !== 'concluido'; i++) { await satisfazerExternos(c.D); await liberar(c.D); await tick(); }
    expect((await pedidoDe(c.D.id)).estado).toBe('concluido');
    expect(await varredura(c.agulhas)).toEqual([]);
  });

  it('atraso visível: 24 h = bloqueado, 7 dias = atrasado, e nunca "concluido" por prazo; continua tentando', async () => {
    const c = await cenario();
    await R('exclusao_pedir', c.D.hash);
    await passarCarencia(c.D);
    await tick();
    await adm.query(`UPDATE balcao.pedido_exclusao SET executar_em = now() - interval '25 hours' WHERE conta_id = $1`, [c.D.id]);
    await liberar(c.D); await tick();
    expect((await pedidoDe(c.D.id)).estado).toBe('bloqueado');
    await adm.query(`UPDATE balcao.pedido_exclusao SET executar_em = now() - interval '8 days' WHERE conta_id = $1`, [c.D.id]);
    await liberar(c.D); await tick();
    expect((await pedidoDe(c.D.id)).estado).toBe('atrasado');
    const s = await q<{ b: number }>(`SELECT count(*)::int AS b FROM balcao.pedido_exclusao WHERE estado = 'atrasado'`);
    expect(s[0]!.b).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 6 && (await pedidoDe(c.D.id)).estado !== 'concluido'; i++) { await satisfazerExternos(c.D); await liberar(c.D); await tick(); }
    expect((await pedidoDe(c.D.id)).estado).toBe('concluido');   // retomou normalmente
  });

  it('dois ticks em corrida sobre a mesma exclusão: um executa, o outro sai ocupado; nada duplicado', async () => {
    const c = await cenario();
    await R('exclusao_pedir', c.D.hash);
    await passarCarencia(c.D);
    await satisfazerExternos(c.D, { auth: false, storage: false });   // (ainda sem supressão executada: o diário vem depois)
    const [a, b] = await Promise.all([tick(bff[1] as pg.Client), tick(bff[2] as pg.Client)]);
    const ocupados = [a, b].filter((x) => x.corpo.ocupado === true).length;
    expect(ocupados === 1 || ocupados === 0).toBe(true);   // se um terminar antes do outro começar, os dois rodam em série
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito = 'executada'`, [c.D.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio_evento WHERE anuncio_id = $1 AND para = 'removido'`, [c.adAtivo])).toBe(1);
    expect((await pedidoDe(c.D.id)).etapas_feitas.filter((e: string) => e === 'fase1')).toHaveLength(1);
  });
});
