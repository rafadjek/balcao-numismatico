import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, novoBanco, violacoes } from './suporte.ts';

/**
 * L4B2: o que a 0131 acrescenta ao banco da moderação (contrato v3). Cada função nova ou trocada com pelo menos um negativo.
 * Banco real, conexões reais como service_role (o BFF), relógio mexido reescrevendo datas.
 */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ip_hmac: sha('ip-teste') });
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
const mkMod = async (): Promise<Conta> => { const c = await mkConta(); await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [c.id]); return c; };
const mkAdmin = async (): Promise<Conta> => { const c = await mkConta(); await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [c.id]); return c; };
const semPapeis = (): Promise<unknown> => adm.query(`DELETE FROM balcao.papel`);
const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };
const DADOS_MOEDA = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda ficticia de teste', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC', peso_g: 5.1, diametro_mm: 25, anomalias: ['mula'] } };
async function fotoPrivada(c: Conta): Promise<string> {
  return (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1000, 800, 600, $2) RETURNING id`, [c.id, sha(`f-${uniq()}`)]))[0]!.id;
}
async function rascunho(c: Conta): Promise<{ id: string; versao: number }> {
  const r = await R('anuncio_criar', c.hash, DADOS_MOEDA);
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  const f1 = await fotoPrivada(c); const f2 = await fotoPrivada(c);
  const e = await R('anuncio_editar', c.hash, { id: r.corpo.id, versao: r.corpo.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, JSON.stringify(e.corpo)).toBe(200);
  return { id: r.corpo.id as string, versao: e.corpo.versao as number };
}
async function pendente(dono: Conta): Promise<{ id: string; versao: number }> {
  const r = await rascunho(dono);
  const x = await R('anuncio_acao', dono.hash, { id: r.id, acao: 'enviar', versao: r.versao });
  expect(x.status, JSON.stringify(x.corpo)).toBe(200);
  return { id: r.id, versao: x.corpo.versao as number };
}
async function ativo(dono: Conta, mod: Conta): Promise<{ id: string; versao: number }> {
  const p = await pendente(dono);
  const d = await R('moderacao_decidir', mod.hash, { id: p.id, acao: 'aprovar', versao: p.versao, checklist: CHK });
  expect(d.status, JSON.stringify(d.corpo)).toBe(200);
  return { id: p.id, versao: d.corpo.versao as number };
}
const versaoConta = async (id: string): Promise<number> => (await q<{ versao: number }>(`SELECT versao FROM balcao.conta WHERE id = $1`, [id]))[0]!.versao;
const FIM = (): string => new Date(Date.now() + 86400_000).toISOString();
const suspender = (mod: Conta, alvo: Conta): Promise<Resp> => R('sancao_aplicar', mod.hash, { conta_id: alvo.id, tipo: 'suspensao', motivo: 'abuso', fim: FIM() });
const sancaoDe = async (conta: string): Promise<string> => (await q<{ id: string }>(`SELECT id FROM balcao.sancao WHERE conta_id = $1 ORDER BY inicio DESC LIMIT 1`, [conta]))[0]!.id;

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  // 0420: estes testes cobrem a fila de aprovação manual (publicacao_automatica = 0, o freio de emergência).
  await adm.query(`UPDATE balcao.config SET valor = '0' WHERE chave = 'publicacao_automatica'`);
  const l = await abrirLogins(adm, banco, 'service_role', 8);
  bff = l.clientes;
  fecharBff = l.fechar;
});
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('0131: tabelas e permissões', () => {
  it('política sem violações; CHECKs novos (alvo conta, encerramento manual) valem e os antigos continuam; as 2 funções novas só para service_role', async () => {
    expect(await violacoes(adm)).toEqual([]);
    const dec = await ativo(await mkConta(), await mkMod());
    const ins = (alvo: string): Promise<{ ok: boolean; code?: string }> => comoPapel(adm, 'balcao_app',
      `INSERT INTO balcao.denuncia (denunciante_id, alvo_tipo, alvo_id, motivo) VALUES ('${crypto.randomUUID()}', '${alvo}', '${dec.id}', 'abuso')`);
    expect((await ins('avaliacao')).code).toBe('23503');                     // 0140: avaliação passa a ser alvo válido (aqui só falha a FK do denunciante fictício)
    expect((await ins('qualquer')).code).toBe('23514');
    expect((await ins('conta')).code).toBe('23503');                        // passou pelo CHECK; parou na FK do denunciante
    const mod = await mkMod(); const alvo = await mkConta();
    expect((await suspender(mod, alvo)).status).toBe(201);
    const bad = await comoPapel(adm, 'balcao_app', `UPDATE balcao.sancao SET encerrada_em = now(), encerrada_motivo = 'qualquer' WHERE conta_id = '${alvo.id}'`);
    expect(bad).toEqual({ ok: false, code: '23514' });
    expect((await comoPapel(adm, 'balcao_app', `UPDATE balcao.sancao SET encerrada_em = now(), encerrada_motivo = 'manual' WHERE conta_id = '${alvo.id}'`)).ok).toBe(true);
    const f = await q<{ nome: string; sr: boolean; an: boolean; au: boolean; dono: string }>(
      `SELECT p.proname AS nome, has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr, has_function_privilege('anon', p.oid, 'EXECUTE') AS an,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS au, pg_get_userbyid(p.proowner) AS dono
         FROM pg_proc p WHERE p.pronamespace = 'api'::regnamespace AND p.proname IN ('sancoes_listar', 'sancao_encerrar') ORDER BY 1`);
    expect(f).toEqual([{ nome: 'sancao_encerrar', sr: true, an: false, au: false, dono: 'balcao_app' }, { nome: 'sancoes_listar', sr: true, an: false, au: false, dono: 'balcao_app' }]);
    await expect((bff[0] as pg.Client).query(`SELECT interno.tg_decisao_ciclo()`)).rejects.toMatchObject({ code: '42501' });
  });
});

describe('fila e detalhe: só os campos do contrato v3', () => {
  it('fila de anúncios, denúncias (com denuncias_no_alvo) e contestações; sem proprio nem prioridade; só moderação', async () => {
    await semPapeis();
    const mod = await mkMod(); const dono = await mkConta(); const comum = await mkConta();
    const p = await pendente(dono);
    const fa = await R('moderacao_fila', mod.hash, { tipo: 'anuncios' });
    expect(fa.status).toBe(200);
    const it = (fa.corpo.itens as Array<Record<string, unknown>>).find((x) => x.id === p.id)!;
    expect(Object.keys(it).sort()).toEqual(['codigo', 'enviado_em', 'estado', 'id', 'pausas_abertas', 'titulo']);
    const a = await ativo(dono, mod);
    const cs = [await mkConta(), await mkConta(), await mkConta()];
    for (const c of cs.slice(0, 2)) expect((await R('denuncia_criar', c.hash, { alvo_tipo: 'anuncio', alvo_id: a.id, motivo: 'fraude' })).status).toBe(202);
    const fd = (await R('moderacao_fila', mod.hash, { tipo: 'denuncias', limite: 50 })).corpo.itens as Array<Record<string, unknown>>;
    const daqui = fd.filter((x) => x.alvo_id === a.id);
    expect(daqui).toHaveLength(2);
    expect(Object.keys(daqui[0]!).sort()).toEqual(['alvo_id', 'alvo_tipo', 'criada_em', 'denuncias_no_alvo', 'id', 'motivo']);
    expect(daqui.every((x) => x.denuncias_no_alvo === 2)).toBe(true);
    await R('denuncia_criar', cs[2]!.hash, { alvo_tipo: 'anuncio', alvo_id: a.id, motivo: 'fraude' });
    const fd2 = ((await R('moderacao_fila', mod.hash, { tipo: 'denuncias', limite: 50 })).corpo.itens as Array<Record<string, unknown>>).filter((x) => x.alvo_id === a.id);
    expect(fd2.every((x) => x.denuncias_no_alvo === 3)).toBe(true);
    // contestação
    const alvo = await mkConta();
    expect((await suspender(mod, alvo)).status).toBe(201);
    const dec = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'suspender'`, [alvo.id]))[0]!.id;
    expect((await R('contestacao_criar', alvo.hash, { decisao_id: dec, texto: 'Foi um engano, peço revisão' })).status).toBe(201);
    const fc = (await R('moderacao_fila', mod.hash, { tipo: 'contestacoes' })).corpo.itens as Array<Record<string, unknown>>;
    expect(Object.keys(fc[0]!).sort()).toEqual(['criada_em', 'decisao_id', 'id']);
    // negativos
    expect((await R('moderacao_fila', comum.hash, { tipo: 'anuncios' })).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await R('moderacao_fila', mod.hash, { tipo: 'outra' })).status).toBe(400);
    expect((await R('moderacao_fila', mod.hash, { tipo: 'anuncios', extra: 1 })).status).toBe(400);
    expect((await R('moderacao_fila', null, { tipo: 'anuncios' })).status).toBe(401);
  });

  it('detalhe do anúncio: origem, dono, sem procedencia/proprio/denuncias; rascunho de outra pessoa não aparece', async () => {
    await semPapeis();
    const mod = await mkMod(); const dono = await mkConta(); const comum = await mkConta();
    const p = await pendente(dono);
    await adm.query(`UPDATE balcao.anuncio SET origem = 'ia' WHERE id = $1`, [p.id]);
    const d = await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: p.id });
    expect(d.status, JSON.stringify(d.corpo)).toBe(200);
    expect(Object.keys(d.corpo).sort()).toEqual(['anuncio', 'dono', 'fotos_em_outras_contas', 'historico', 'historico_preco', 'ia', 'origem', 'tipo']);
    expect(d.corpo.origem).toBe('ia');
    expect(d.corpo.anuncio.procedencia).toBeUndefined();
    expect(Object.keys(d.corpo.dono).sort()).toEqual(['conta_nova', 'id', 'nome', 'uf']);
    const rasc = await rascunho(dono);
    expect((await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: rasc.id })).status).toBe(404);
    expect((await R('moderacao_detalhe', comum.hash, { tipo: 'anuncios', id: p.id })).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: crypto.randomUUID() })).status).toBe(404);
    expect((await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: 'nao-e-uuid' })).status).toBe(400);
  });

  it('detalhe de denúncia e de contestação devolve a versão certa também quando o alvo é conta; sem proprio/estado/acao/nota', async () => {
    await semPapeis();
    const mod = await mkMod(); const outro = await mkMod(); const den = await mkConta(); const alvo = await mkConta(); const dono = await mkConta();
    // denúncia de anúncio: versão do anúncio
    const a = await ativo(dono, mod);
    await R('denuncia_criar', den.hash, { alvo_tipo: 'anuncio', alvo_id: a.id, motivo: 'abuso', texto: 'texto da denuncia' });
    const idA = (await q<{ id: string }>(`SELECT id FROM balcao.denuncia WHERE alvo_id = $1`, [a.id]))[0]!.id;
    const da = await R('moderacao_detalhe', mod.hash, { tipo: 'denuncias', id: idA });
    expect(Object.keys(da.corpo).sort()).toEqual(['historico', 'item', 'texto', 'tipo', 'versao']);
    expect(da.corpo.versao).toBe(a.versao);
    expect(da.corpo.texto).toBe('texto da denuncia');
    expect(JSON.stringify(da.corpo)).not.toContain(den.id);
    // denúncia de conta: versão da conta (antes vinha nula)
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'fraude' })).status).toBe(202);
    const idC = (await q<{ id: string }>(`SELECT id FROM balcao.denuncia WHERE alvo_tipo = 'conta' AND alvo_id = $1`, [alvo.id]))[0]!.id;
    const dc = await R('moderacao_detalhe', mod.hash, { tipo: 'denuncias', id: idC });
    expect(dc.corpo.versao).toBe(await versaoConta(alvo.id));
    expect(dc.corpo.item).toMatchObject({ alvo_tipo: 'conta', alvo_id: alvo.id });
    // contestação de suspensão (alvo conta): versão da conta; decisão só com campos do contrato
    const alvo2 = await mkConta();
    expect((await suspender(mod, alvo2)).status).toBe(201);
    const dec = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'suspender'`, [alvo2.id]))[0]!.id;
    const ct = (await R('contestacao_criar', alvo2.hash, { decisao_id: dec, texto: 'Foi um engano, peço revisão' })).corpo.id as string;
    const dd = await R('moderacao_detalhe', outro.hash, { tipo: 'contestacoes', id: ct });
    expect(dd.status, JSON.stringify(dd.corpo)).toBe(200);
    expect(Object.keys(dd.corpo).sort()).toEqual(['decisao', 'decisor_anterior_e_voce', 'historico', 'item', 'tipo', 'versao']);
    expect(Object.keys(dd.corpo.decisao).sort()).toEqual(['alvo_resumo', 'alvo_tipo', 'contestada', 'contestavel_ate', 'em', 'id', 'motivo', 'tipo']);
    expect(dd.corpo.versao).toBe(await versaoConta(alvo2.id));
    expect(dd.corpo.decisao).toMatchObject({ tipo: 'suspensao', alvo_tipo: 'conta', contestada: true });
    expect(dd.corpo.decisor_anterior_e_voce).toBe(false);
    expect((await R('moderacao_detalhe', mod.hash, { tipo: 'contestacoes', id: ct })).corpo.decisor_anterior_e_voce).toBe(true);
    // a versão devolvida é a que a decisão aceita (e a antiga não)
    const j = { id: ct, resultado: 'improcedente', motivo: 'outro', justificativa: 'Mantida a suspensão', versao: dd.corpo.versao };
    expect((await R('contestacao_decidir', outro.hash, { ...j, versao: dd.corpo.versao + 1 })).corpo.codigo).toBe('VERSAO_ALTERADA');
    expect((await R('contestacao_decidir', outro.hash, j)).status).toBe(200);
    expect((await R('moderacao_detalhe', mod.hash, { tipo: 'denuncias', id: crypto.randomUUID() })).status).toBe(404);
  });
});

describe('denúncia com alvo conta (perfil) e avaliação', () => {
  it('criar: 202; duplicada, própria, conta que não se vê, avaliação (404 até o L5) e limite diário compartilhado com anúncio', async () => {
    await semPapeis();
    const mod = await mkMod(); const den = await mkConta(); const alvo = await mkConta(); const susp = await mkConta(); const outro = await mkConta();
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'abuso', texto: 'texto curto' })).status).toBe(202);
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'abuso' })).corpo.codigo).toBe('DENUNCIA_DUPLICADA');
    expect((await R('denuncia_criar', alvo.hash, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'abuso' })).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: crypto.randomUUID(), motivo: 'abuso' })).status).toBe(404);
    expect((await suspender(mod, susp)).status).toBe(201);
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: susp.id, motivo: 'abuso' })).status).toBe(404);   // não é pública
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'avaliacao', alvo_id: crypto.randomUUID(), motivo: 'abuso' })).status).toBe(404);
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'outra', alvo_id: alvo.id, motivo: 'abuso' })).status).toBe(400);
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'qualquer coisa' })).status).toBe(400);
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: outro.id, motivo: 'abuso', papel: 'admin' })).status).toBe(400);
    expect((await R('denuncia_criar', null, { alvo_tipo: 'conta', alvo_id: outro.id, motivo: 'abuso' })).status).toBe(401);
    expect(await n(`SELECT count(*) AS n FROM balcao.denuncia WHERE denunciante_id = $1`, [den.id])).toBe(1);
    // suspensa não denuncia
    expect((await R('denuncia_criar', susp.hash, { alvo_tipo: 'conta', alvo_id: outro.id, motivo: 'abuso' })).corpo.codigo).toBe('CONTA_SUSPENSA');
    // limite de 10/dia vale para conta também
    const alvos = [] as Conta[];
    for (let i = 0; i < 10; i++) alvos.push(await mkConta());
    for (let i = 0; i < 9; i++) expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: alvos[i]!.id, motivo: 'fraude' })).status).toBe(202);
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: alvos[9]!.id, motivo: 'fraude' })).status).toBe(429);
    // 3 denúncias de conta não pausam nada nem mudam o estado da conta
    for (const c of [await mkConta(), await mkConta()]) await R('denuncia_criar', c.hash, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'abuso' });
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [alvo.id]))[0]?.estado).toBe('ativa');
    const fila = (await R('moderacao_fila', mod.hash, { tipo: 'denuncias', limite: 50 })).corpo.itens as Array<{ alvo_id: string; denuncias_no_alvo: number }>;
    expect(fila.filter((x) => x.alvo_id === alvo.id).every((x) => x.denuncias_no_alvo === 3)).toBe(true);
  });

  it('decidir denúncia de conta: versão, caso próprio, decisão repetida, ação de anúncio recusada; sanção posterior encerra o ciclo; duas decisões simultâneas', async () => {
    await semPapeis();
    const mod = await mkMod(); const mod2 = await mkMod(); const den = await mkConta(); const den2 = await mkConta(); const alvo = await mkConta(); const alvo2 = await mkConta();
    await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'fraude' });
    await R('denuncia_criar', mod2.hash, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'fraude' });   // moderador que denunciou
    const [d1, d2] = (await q<{ id: string; denunciante_id: string }>(`SELECT id, denunciante_id FROM balcao.denuncia WHERE alvo_id = $1 ORDER BY em`, [alvo.id]));
    const v = await versaoConta(alvo.id);
    const j = (id: string, extra: Record<string, unknown> = {}) => ({ id, resultado: 'improcedente', motivo: 'outro', justificativa: 'Sem indício de irregularidade', versao: v, ...extra });
    expect((await R('denuncia_decidir', den.hash, j(d1!.id))).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await R('denuncia_decidir', mod.hash, j(d1!.id, { versao: v + 1 }))).corpo.codigo).toBe('VERSAO_ALTERADA');
    expect((await R('denuncia_decidir', mod.hash, { ...j(d1!.id), resultado: 'procedente', acao: 'pausar_anuncio' })).status).toBe(400);
    expect((await R('denuncia_decidir', mod.hash, { ...j(d1!.id), acao: 'suspender_conta' })).status).toBe(400);
    expect((await R('denuncia_decidir', mod2.hash, j(d2!.id))).corpo.codigo).toBe('CASO_PROPRIO');   // o moderador denunciou
    // duas decisões simultâneas sobre a mesma denúncia: uma passa, a outra JA_DECIDIDO
    const [r1, r2] = await Promise.all([rpc(bff[1] as pg.Client, 'denuncia_decidir', mod.hash, j(d1!.id)), rpc(bff[2] as pg.Client, 'denuncia_decidir', mod.hash, j(d1!.id))]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect([r1, r2].find((r) => r.status === 409)!.corpo.codigo).toBe('JA_DECIDIDO');
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.denuncia WHERE id = $1`, [d1!.id]))[0]?.estado).toBe('improcedente');
    expect((await q(`SELECT 1 FROM balcao.auditoria WHERE acao = 'denuncia.decidir' AND alvo_tipo = 'conta' AND alvo_id = $1`, [alvo.id])).length).toBe(1);
    // a sanção encerra o ciclo da conta: as abertas viram encerradas
    expect((await suspender(mod, alvo)).status).toBe(201);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.denuncia WHERE id = $1`, [d2!.id]))[0]?.estado).toBe('encerrada');
    expect((await R('denuncia_decidir', mod.hash, j(d2!.id, { versao: await versaoConta(alvo.id) }))).corpo.codigo).toBe('JA_DECIDIDO');
    // procedente sem ação sobre a conta: aceita
    await R('denuncia_criar', den2.hash, { alvo_tipo: 'conta', alvo_id: alvo2.id, motivo: 'abuso' });
    const d3 = (await q<{ id: string }>(`SELECT id FROM balcao.denuncia WHERE alvo_id = $1`, [alvo2.id]))[0]!.id;
    const ok = await R('denuncia_decidir', mod.hash, { id: d3, resultado: 'procedente', acao: 'nenhuma', motivo: 'abuso', justificativa: 'Confirmado; segue para sanção', versao: await versaoConta(alvo2.id) });
    expect(ok.status, JSON.stringify(ok.corpo)).toBe(200);
    expect(ok.corpo).toMatchObject({ estado: 'ativa', versao: await versaoConta(alvo2.id), revisao_sem_segundo_moderador: false });
  });
});

describe('sanções: listar e encerrar (A28)', () => {
  it('listar: campos do contrato, filtro ativa/encerrada, cursor, nunca quem decidiu; suspensão vencida aparece encerrada por prazo; só moderação', async () => {
    await semPapeis();
    const mod = await mkMod(); const adminC = await mkAdmin(); const comum = await mkConta();
    const contas = [await mkConta(), await mkConta(), await mkConta()];
    expect((await suspender(mod, contas[0]!)).status).toBe(201);
    expect((await suspender(mod, contas[1]!)).status).toBe(201);
    expect((await R('sancao_aplicar', adminC.hash, { conta_id: contas[2]!.id, tipo: 'banimento', motivo: 'fraude' })).status).toBe(201);
    const ids = new Set(contas.map((c) => c.id));
    const todas = await R('sancoes_listar', mod.hash, { limite: 50 });
    expect(todas.status, JSON.stringify(todas.corpo)).toBe(200);
    const itens = (todas.corpo.itens as Array<Record<string, any>>).filter((x) => ids.has(x.conta_id)); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(itens).toHaveLength(3);
    expect(Object.keys(itens[0]!).sort()).toEqual(['conta_id', 'conta_nome', 'encerrada_em', 'encerrada_motivo', 'fim', 'id', 'inicio', 'motivo', 'tipo', 'versao']);
    expect(itens.map((x) => x.conta_id)).toEqual([contas[2]!.id, contas[1]!.id, contas[0]!.id]);   // mais recente primeiro
    expect(itens[0]).toMatchObject({ tipo: 'banimento', fim: null, encerrada_em: null, versao: await versaoConta(contas[2]!.id) });
    expect(JSON.stringify(todas.corpo)).not.toContain(mod.id);
    expect(JSON.stringify(todas.corpo)).not.toContain(adminC.id);
    // cursor: páginas de 2 cobrem tudo, sem repetir
    const vistos: string[] = []; let cur: string | null = null;
    for (let i = 0; i < 30; i++) {
      const pg: Resp = await R('sancoes_listar', mod.hash, { limite: 2, ...(cur ? { cursor: cur } : {}) });
      expect((pg.corpo.itens as unknown[]).length).toBeLessThanOrEqual(2);
      vistos.push(...(pg.corpo.itens as Array<{ id: string }>).map((x) => x.id));
      cur = pg.corpo.proximo_cursor as string | null;
      if (!cur) break;
    }
    expect(cur).toBeNull();
    expect(new Set(vistos).size).toBe(vistos.length);
    expect(vistos).toEqual((todas.corpo.itens as Array<{ id: string }>).map((x) => x.id));
    // vencida pelo relógio: some das ativas e aparece como encerrada por prazo
    await adm.query(`UPDATE balcao.sancao SET inicio = now() - interval '2 days', fim = now() - interval '1 second' WHERE conta_id = $1`, [contas[0]!.id]);
    const ativas = ((await R('sancoes_listar', mod.hash, { estado: 'ativa', limite: 50 })).corpo.itens as Array<{ conta_id: string }>).filter((x) => ids.has(x.conta_id));
    expect(ativas.map((x) => x.conta_id).sort()).toEqual([contas[1]!.id, contas[2]!.id].sort());
    const enc = ((await R('sancoes_listar', mod.hash, { estado: 'encerrada', limite: 50 })).corpo.itens as Array<{ conta_id: string; encerrada_motivo: string }>).filter((x) => ids.has(x.conta_id));
    expect(enc).toHaveLength(1);
    expect(enc[0]).toMatchObject({ conta_id: contas[0]!.id, encerrada_motivo: 'prazo' });
    // negativos
    expect((await R('sancoes_listar', comum.hash, {})).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await R('sancoes_listar', null, {})).status).toBe(401);
    expect((await R('sancoes_listar', mod.hash, { estado: 'qualquer' })).status).toBe(400);
    expect((await R('sancoes_listar', mod.hash, { limite: 0 })).status).toBe(400);
    expect((await R('sancoes_listar', mod.hash, { cursor: 'x' })).status).toBe(400);
    expect((await R('sancoes_listar', mod.hash, { outra: 1 })).status).toBe(400);
  });

  it('encerrar: reintegra, sobe a versão, grava decisão, auditoria e aviso; repetir dá JA_DECIDIDO; versão velha, caso próprio, papel e entrada inválida recusados', async () => {
    await semPapeis();
    const mod = await mkMod(); const mod2 = await mkMod(); const adminC = await mkAdmin(); const comum = await mkConta();
    const alvo = await mkConta(); const banida = await mkConta(); const adm2 = await mkAdmin();
    expect((await suspender(mod, alvo)).status).toBe(201);
    const sid = await sancaoDe(alvo.id);
    const v = await versaoConta(alvo.id);
    const E = (quem: Conta, dados: Record<string, unknown>, id = sid): Promise<Resp> => R('sancao_encerrar', quem.hash, { id, ...dados });
    const ok = { motivo: 'Revisão: a medida foi desproporcional', versao: v };
    expect((await E(comum, ok)).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await R('sancao_encerrar', null, { id: sid, ...ok })).status).toBe(401);
    expect((await E(mod2, { ...ok, motivo: 'abc' })).status).toBe(400);
    expect((await E(mod2, { ...ok, versao: 0 })).status).toBe(400);
    expect((await E(mod2, { ...ok, extra: 1 })).status).toBe(400);
    expect((await E(mod2, ok, 'nao-uuid')).status).toBe(400);
    expect((await E(mod2, ok, crypto.randomUUID())).status).toBe(404);
    expect((await E(mod2, { ...ok, versao: v + 1 })).corpo.codigo).toBe('VERSAO_ALTERADA');
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [alvo.id]))[0]?.estado).toBe('suspensa');   // nada mudou
    const r = await E(mod2, ok);
    expect(r, JSON.stringify(r.corpo)).toMatchObject({ status: 200, corpo: { sancao_id: sid, tipo: 'suspensao', encerrada: true, versao: v + 1 } });
    expect((await q<{ estado: string; versao: number }>(`SELECT estado, versao FROM balcao.conta WHERE id = $1`, [alvo.id]))[0]).toEqual({ estado: 'ativa', versao: v + 1 });
    expect((await q<{ encerrada_motivo: string }>(`SELECT encerrada_motivo FROM balcao.sancao WHERE id = $1`, [sid]))[0]?.encerrada_motivo).toBe('manual');
    expect(await n(`SELECT count(*) AS n FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'reintegrar' AND moderador_id = $2`, [alvo.id, mod2.id])).toBe(1);
    const aud = (await q<{ depois: Record<string, unknown>; ator_tipo: string }>(`SELECT depois, ator_tipo FROM balcao.auditoria WHERE acao = 'sancao.encerrar' AND alvo_id = $1`, [alvo.id]));
    expect(aud).toEqual([{ depois: { estado: 'ativa', motivo: 'manual' }, ator_tipo: 'moderador' }]);
    expect(JSON.stringify(aud)).not.toContain('desproporcional');
    expect(await n(`SELECT count(*) AS n FROM balcao.notificacao WHERE conta_id = $1 AND tipo = 'sancao_encerrada'`, [alvo.id])).toBe(1);
    expect((await R('resolver_sessao', alvo.hash, {})).corpo.estado).toBe('ativa');
    expect((await E(mod2, { ...ok, versao: v + 1 })).corpo.codigo).toBe('JA_DECIDIDO');
    const listada = (await R('sancoes_listar', mod.hash, { estado: 'encerrada', limite: 50 })).corpo.itens as Array<{ id: string; encerrada_motivo: string }>;
    expect(listada.find((x) => x.id === sid)?.encerrada_motivo).toBe('manual');
    // caso próprio: a moderadora suspensa por outro moderador não encerra a própria sanção (e o papel dela some ao ser suspensa)
    const m3 = await mkMod();
    expect((await suspender(mod, m3)).status).toBe(201);
    expect((await R('sancao_encerrar', m3.hash, { id: await sancaoDe(m3.id), ...ok, versao: await versaoConta(m3.id) })).status).toBe(403);
    // banimento e conta admin: só admin
    expect((await R('sancao_aplicar', adminC.hash, { conta_id: banida.id, tipo: 'banimento', motivo: 'fraude' })).status).toBe(201);
    const sb = await sancaoDe(banida.id);
    expect((await E(mod2, { ...ok, versao: await versaoConta(banida.id) }, sb)).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await E(adminC, { ...ok, versao: await versaoConta(banida.id) }, sb)).status).toBe(200);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [banida.id]))[0]?.estado).toBe('ativa');
    expect((await suspender(adminC, adm2)).status).toBe(201);
    expect((await E(mod2, { ...ok, versao: await versaoConta(adm2.id) }, await sancaoDe(adm2.id))).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    // suspensão já vencida pelo relógio: o sistema encerrou; encerrar de novo dá JA_DECIDIDO
    const velha = await mkConta();
    expect((await suspender(mod, velha)).status).toBe(201);
    const sv = await sancaoDe(velha.id);
    await adm.query(`UPDATE balcao.sancao SET inicio = now() - interval '2 days', fim = now() - interval '1 second' WHERE id = $1`, [sv]);
    expect((await E(mod2, { ...ok, versao: await versaoConta(velha.id) }, sv)).corpo.codigo).toBe('JA_DECIDIDO');
  }, 120_000);

  it('duas moderações encerrando a mesma sanção ao mesmo tempo: uma vale, a outra JA_DECIDIDO; um só aviso e uma só decisão', async () => {
    await semPapeis();
    const mod = await mkMod(); const a = await mkMod(); const b = await mkMod(); const alvo = await mkConta();
    expect((await suspender(mod, alvo)).status).toBe(201);
    const sid = await sancaoDe(alvo.id);
    const dados = { id: sid, motivo: 'Revisão conjunta do caso', versao: await versaoConta(alvo.id) };
    const [r1, r2] = await Promise.all([rpc(bff[1] as pg.Client, 'sancao_encerrar', a.hash, dados), rpc(bff[2] as pg.Client, 'sancao_encerrar', b.hash, dados)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect([r1, r2].find((r) => r.status === 409)!.corpo.codigo).toBe('JA_DECIDIDO');
    expect(await n(`SELECT count(*) AS n FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'reintegrar'`, [alvo.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.notificacao WHERE conta_id = $1 AND tipo = 'sancao_encerrada'`, [alvo.id])).toBe(1);
  });
});

describe('mídia: a moderação vê as fotos do que analisa', () => {
  it('moderador vê foto de anúncio pendente; usuário comum, não; rascunho continua fechado para a moderação; o dono segue vendo as suas', async () => {
    await semPapeis();
    const mod = await mkMod(); const dono = await mkConta(); const comum = await mkConta();
    const p = await pendente(dono);
    const fotos = (await q<{ id: string }>(`SELECT id FROM balcao.foto WHERE anuncio_id = $1`, [p.id])).map((x) => x.id);
    expect(fotos).toHaveLength(2);
    const vis = (await R('midia_conferir', mod.hash, { ids: fotos })).corpo.itens as Array<{ id: string; dono: boolean; publica: boolean }>;
    expect(vis).toHaveLength(2);
    expect(vis.every((x) => x.dono && !x.publica)).toBe(true);
    expect((await R('midia_conferir', comum.hash, { ids: fotos })).corpo.itens).toEqual([]);
    expect((await R('midia_conferir', null, { ids: fotos })).corpo.itens).toEqual([]);
    expect(((await R('midia_conferir', dono.hash, { ids: fotos })).corpo.itens as unknown[]).length).toBe(2);
    const rasc = await rascunho(dono);
    const fr = (await q<{ id: string }>(`SELECT id FROM balcao.foto WHERE anuncio_id = $1`, [rasc.id])).map((x) => x.id);
    expect((await R('midia_conferir', mod.hash, { ids: fr })).corpo.itens).toEqual([]);
    // moderador sem papel (retirado na tabela) perde o acesso na hora
    await adm.query(`DELETE FROM balcao.papel WHERE conta_id = $1`, [mod.id]);
    expect((await R('midia_conferir', mod.hash, { ids: fotos })).corpo.itens).toEqual([]);
  });
});

describe('decisões do usuário', () => {
  it('GET /decisoes só com os campos do contrato (sem acao, nota nem contestacao_id); de outra pessoa nada; suspensão aparece como suspensao', async () => {
    await semPapeis();
    const mod = await mkMod(); const dono = await mkConta(); const outro = await mkConta();
    const p = await pendente(dono);
    expect((await R('moderacao_decidir', mod.hash, { id: p.id, acao: 'recusar', versao: p.versao, motivo: 'fotos_insuficientes', nota: 'Falta o reverso' })).status).toBe(200);
    expect((await suspender(mod, dono)).status).toBe(201);
    const d = (await R('decisoes_minhas', dono.hash, {})).corpo.itens as Array<Record<string, unknown>>;
    expect(d).toHaveLength(2);
    for (const x of d) expect(Object.keys(x).sort()).toEqual(['alvo_resumo', 'alvo_tipo', 'contestada', 'contestavel_ate', 'em', 'id', 'motivo', 'tipo']);
    expect(d.map((x) => x.tipo)).toEqual(['suspensao', 'recusa']);
    expect(JSON.stringify(d)).not.toMatch(/Falta o reverso/);
    expect(JSON.stringify(d)).not.toContain(mod.id);
    expect((await R('decisoes_minhas', outro.hash, {})).corpo.itens).toEqual([]);
    expect((await R('decisoes_minhas', null, {})).status).toBe(401);
  });
});
