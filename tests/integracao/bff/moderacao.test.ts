import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DetalheModeracao, ListaNotificacoes } from '@balcao/shared/contratos';
import { ORIGEM, SENHA, cookieDe, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/** L4B2: rotas de moderação, denúncia, contestação, sanções, papéis e avisos com HTTP real, banco real e duas instâncias do BFF. */
let a: Ambiente; let A: Bff; let B: Bff;
interface Pessoa { id: string; email: string; cookie: string; csrf: string }
const capturadas: Resp[] = [];
let seq = 0;
const JPEG = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`ficticio-${++seq}-${crypto.randomUUID()}`)]);
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 200 Réis ficticia', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC' } };
const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };

const pessoa = async (bff: Bff, nome = 'Pessoa Ficticia'): Promise<Pessoa> => {
  const c = await criarConta(a, bff, nome);
  const e = await entrar(bff, c.email, c.senha);
  return { id: c.id, email: c.email, cookie: e.cookie, csrf: e.csrf };
};
async function h(bff: Bff, metodo: string, caminho: string, p: Pessoa | null, corpo?: unknown, cab?: Record<string, string>): Promise<Resp> {
  const r = await http(bff.url, metodo, caminho, { ...(p ? { cookie: p.cookie, csrf: p.csrf } : {}), ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}), ...(cab ? { cab } : {}) });
  capturadas.push(r);
  return r;
}
async function foto(p: Pessoa): Promise<string> {
  const hd = new Headers({ origin: ORIGEM, 'content-type': 'image/jpeg', 'x-ip-teste': novoIp(), cookie: p.cookie, 'x-csrf': p.csrf });
  const r = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: hd, body: JPEG() });
  const j = JSON.parse(await r.text()) as { id: string };
  expect(r.status).toBe(201);
  return j.id;
}
/** Anúncio pendente pelas rotas reais (rascunho, 2 fotos, enviar). */
async function pendente(p: Pessoa, extra: Record<string, unknown> = {}): Promise<{ id: string; codigo: string; versao: number }> {
  const c = await h(A, 'POST', '/api/meus-anuncios', p, { ...DADOS, ...extra });
  expect(c.status, c.texto).toBe(201);
  const f1 = await foto(p); const f2 = await foto(p);
  const e = await h(A, 'PUT', `/api/meus-anuncios/${c.json.id}`, p, { ...DADOS, ...extra, versao: c.json.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, e.texto).toBe(200);
  const x = await h(A, 'POST', `/api/meus-anuncios/${c.json.id}/acoes`, p, { acao: 'enviar', versao: e.json.versao });
  expect(x.status, x.texto).toBe(200);
  return { id: c.json.id, codigo: c.json.erro?.codigo, versao: x.json.versao };
}
const aprovar = (bff: Bff, mod: Pessoa, an: { id: string; versao: number }): Promise<Resp> => h(bff, 'POST', `/api/moderacao/anuncios/${an.id}/decisao`, mod, { acao: 'aprovar', versao: an.versao, checklist: CHK });
async function ativo(p: Pessoa, mod: Pessoa): Promise<{ id: string; codigo: string; versao: number }> {
  const an = await pendente(p);
  const r = await aprovar(A, mod, an);
  expect(r.status, r.texto).toBe(200);
  return { ...an, versao: r.json.versao };
}
const papel = (p: Pessoa, pp: 'moderador' | 'admin'): Promise<unknown> => a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [p.id, pp]);
const semPapeis = (): Promise<unknown> => a.adm.query(`DELETE FROM balcao.papel`);
async function decisaoEm(onde: string, valor: string, p: unknown[]): Promise<void> {
  await a.adm.query('BEGIN');
  await a.adm.query(`ALTER TABLE balcao.decisao DISABLE TRIGGER decisao_imutavel`);
  await a.adm.query(`UPDATE balcao.decisao SET em = ${valor} WHERE ${onde}`, p);
  await a.adm.query(`ALTER TABLE balcao.decisao ENABLE TRIGGER decisao_imutavel`);
  await a.adm.query('COMMIT');
}
const FIM = (min = 60): string => new Date(Date.now() + min * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const versaoConta = async (id: string): Promise<number> => Number((await a.adm.query(`SELECT versao FROM balcao.conta WHERE id = $1`, [id])).rows[0].versao);
const estadoAnuncio = async (id: string): Promise<string> => String((await a.adm.query(`SELECT estado FROM balcao.anuncio WHERE id = $1`, [id])).rows[0].estado);
/** /sessao devolve o e-mail da própria pessoa: fica fora da varredura de contato. */
const sessao = (bff: Bff, p: Pessoa): Promise<Resp> => http(bff.url, 'GET', '/api/sessao', { cookie: p.cookie, csrf: p.csrf, ip: novoIp() });
const numDe = async (id: string): Promise<string> => `NUM-${String((await a.adm.query(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [id])).rows[0].numero)}`;

let dono: Pessoa; let comum: Pessoa; let mod1: Pessoa; let mod2: Pessoa; let adm1: Pessoa; let d1: Pessoa; let d2: Pessoa; let d3: Pessoa; let alvo: Pessoa;

beforeAll(async () => {
  a = await montarAmbiente({ publicacaoAutomatica: false });
  await a.config('foto_proc_conta', 20);
  A = await a.criarBff(); B = await a.criarBff();
  dono = await pessoa(A, 'Vendedora Ficticia'); comum = await pessoa(B, 'Comum Ficticia'); mod1 = await pessoa(A, 'Moderador Um'); mod2 = await pessoa(B, 'Moderador Dois');
  adm1 = await pessoa(A, 'Admin Ficticio'); d1 = await pessoa(A, 'Denunciante Um'); d2 = await pessoa(B, 'Denunciante Dois'); d3 = await pessoa(A, 'Denunciante Tres'); alvo = await pessoa(B, 'Alvo Ficticio');
  await papel(mod1, 'moderador'); await papel(mod2, 'moderador'); await papel(adm1, 'admin');
}, 240_000);
afterAll(async () => { await a?.encerrar(); });

describe('papéis, CSRF e sessão (nenhuma rota de moderação abre para quem não tem papel na tabela)', () => {
  it('usuário comum e visitante: 403/401 em todas as rotas de moderação e de admin; papel forjado em corpo, query, cabeçalho e cookie não vale; CSRF e Origin exigidos', async () => {
    const id = crypto.randomUUID();
    const leituras = ['/api/moderacao/anuncios', '/api/moderacao/denuncias', '/api/moderacao/contestacoes', '/api/moderacao/sancoes', `/api/moderacao/anuncios/${id}`, `/api/admin/papeis/${id}/moderador`];
    for (const r of leituras) {
      expect((await h(B, 'GET', r, comum)).json.erro?.codigo, r).toBe('PAPEL_NAO_PERMITIDO');
      expect((await h(B, 'GET', r, null)).status, r).toBe(401);
    }
    const escritas: Array<[string, string, unknown]> = [
      ['POST', `/api/moderacao/anuncios/${id}/decisao`, { acao: 'aprovar', versao: 1, checklist: CHK }],
      ['POST', `/api/moderacao/denuncias/${id}/decisao`, { resultado: 'improcedente', motivo: 'outro', justificativa: 'Sem indício algum', versao: 1 }],
      ['POST', `/api/moderacao/contestacoes/${id}/decisao`, { resultado: 'improcedente', motivo: 'outro', justificativa: 'Sem indício algum', versao: 1 }],
      ['POST', `/api/moderacao/contas/${id}/sancoes`, { tipo: 'suspensao', motivo: 'abuso', fim: FIM() }],
      ['POST', `/api/moderacao/sancoes/${id}/encerrar`, { motivo: 'Revisão do caso', versao: 1 }],
      ['PUT', `/api/admin/papeis/${comum.id}/moderador`, { motivo: 'Quero ser moderador' }],
      ['DELETE', `/api/admin/papeis/${comum.id}/moderador`, undefined]
    ];
    for (const [m, r, corpo] of escritas) {
      expect((await h(B, m, r, comum, corpo)).json.erro?.codigo, `${m} ${r}`).toBe('PAPEL_NAO_PERMITIDO');
      expect((await h(B, m, r, null, corpo)).status, `${m} ${r}`).toBe(401);
    }
    // forjar: nada vem do cliente
    expect((await h(B, 'GET', '/api/moderacao/anuncios?papel=admin', comum)).status).toBe(400);
    expect((await h(B, 'GET', '/api/moderacao/anuncios', comum, undefined, { 'x-papel': 'admin', 'x-balcao-papeis': 'admin' })).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await h(B, 'POST', `/api/moderacao/contas/${alvo.id}/sancoes`, comum, { tipo: 'banimento', motivo: 'abuso', papel: 'admin' })).status).toBe(400);
    expect((await h(B, 'GET', '/api/moderacao/anuncios', { ...comum, cookie: `${comum.cookie}; papel=admin; role=moderador` })).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await h(B, 'GET', '/api/moderacao/anuncios', mod1)).status).toBe(200);
    // negativo do papel: retirado na tabela, perde na hora
    await a.adm.query(`DELETE FROM balcao.papel WHERE conta_id = $1`, [mod2.id]);
    expect((await h(A, 'GET', '/api/moderacao/anuncios', mod2)).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    await papel(mod2, 'moderador');
    expect((await h(A, 'GET', '/api/moderacao/anuncios', mod2)).status).toBe(200);
    // moderador não é admin
    expect((await h(A, 'GET', `/api/admin/papeis/${mod1.id}/moderador`, mod1)).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    // CSRF e Origin
    const an = await pendente(dono);
    const sem = await http(A.url, 'POST', `/api/moderacao/anuncios/${an.id}/decisao`, { cookie: mod1.cookie, corpo: { acao: 'aprovar', versao: an.versao, checklist: CHK }, ip: novoIp() });
    expect(sem.json.erro?.codigo).toBe('CSRF_INVALIDO');
    const errado = await http(A.url, 'POST', `/api/moderacao/anuncios/${an.id}/decisao`, { cookie: mod1.cookie, csrf: 'x'.repeat(64), corpo: { acao: 'aprovar', versao: an.versao, checklist: CHK }, ip: novoIp() });
    expect(errado.json.erro?.codigo).toBe('CSRF_INVALIDO');
    const outraOrigem = await http(A.url, 'POST', `/api/moderacao/anuncios/${an.id}/decisao`, { cookie: mod1.cookie, csrf: mod1.csrf, origem: 'https://evil.example', corpo: { acao: 'aprovar', versao: an.versao, checklist: CHK }, ip: novoIp() });
    expect(outraOrigem.status).toBe(403);
    expect(await estadoAnuncio(an.id)).toBe('pendente');
    // o CSRF de outra pessoa não serve
    expect((await http(A.url, 'POST', `/api/moderacao/anuncios/${an.id}/decisao`, { cookie: mod1.cookie, csrf: mod2.csrf, corpo: { acao: 'aprovar', versao: an.versao, checklist: CHK }, ip: novoIp() })).json.erro?.codigo).toBe('CSRF_INVALIDO');
  });
});

describe('E2E por papel: usuário envia, moderador analisa e decide, usuário é avisado', () => {
  it('fila mais antiga primeiro, detalhe com fotos presas à sessão, aprovar exige checklist e versão; aviso ao dono; moderador não aprova o próprio anúncio', async () => {
    const x = await pendente(dono, { titulo: 'Primeira da fila ficticia' });
    const y = await pendente(dono, { titulo: 'Segunda da fila ficticia' });
    const fila = await h(B, 'GET', '/api/moderacao/anuncios?limite=50', mod1);
    expect(fila.status, fila.texto).toBe(200);
    const ids = (fila.json.itens as Array<{ id: string }>).map((i) => i.id);
    expect(ids.indexOf(x.id)).toBeLessThan(ids.indexOf(y.id));
    const det = await h(B, 'GET', `/api/moderacao/anuncios/${x.id}`, mod1);
    expect(det.status, det.texto).toBe(200);
    expect(DetalheModeracao.safeParse(det.json).success).toBe(true);
    expect(det.json).toMatchObject({ tipo: 'anuncios', origem: 'web', dono: { id: dono.id } });
    const url = det.json.anuncio.fotos[0].url_privada as string;
    const ver = await fetch(`${A.url}${url}`, { headers: { cookie: mod1.cookie } });
    expect([ver.status, ver.headers.get('content-type'), ver.headers.get('cache-control')]).toEqual([200, 'image/webp', 'private, no-store']);
    await ver.arrayBuffer();
    expect((await fetch(`${A.url}${url}`, { headers: { cookie: mod2.cookie } })).status).toBe(403);     // preso à sessão
    expect((await fetch(`${A.url}${url}`, { headers: { cookie: comum.cookie } })).status).toBe(403);
    expect((await fetch(`${A.url}${url}`)).status).toBe(403);
    // aprovar: sem checklist 400; checklist incompleto recusado; versão velha 409; ok
    expect((await h(A, 'POST', `/api/moderacao/anuncios/${x.id}/decisao`, mod1, { acao: 'aprovar', versao: x.versao })).status).toBe(400);
    expect((await h(A, 'POST', `/api/moderacao/anuncios/${x.id}/decisao`, mod1, { acao: 'aprovar', versao: x.versao, checklist: { ...CHK, texto: false } })).json.erro?.codigo).toBe('CHECKLIST_PENDENTE');
    expect((await h(A, 'POST', `/api/moderacao/anuncios/${x.id}/decisao`, mod1, { acao: 'aprovar', versao: x.versao + 5, checklist: CHK })).json.erro?.codigo).toBe('VERSAO_ALTERADA');
    expect((await h(A, 'POST', `/api/moderacao/anuncios/${x.id}/decisao`, mod1, { acao: 'recusar', versao: x.versao })).status).toBe(400);   // recusar exige motivo
    const ok = await aprovar(A, mod1, x);
    expect(ok.json).toMatchObject({ estado: 'ativo', revisao_sem_segundo_moderador: false });
    expect((await h(B, 'GET', `/api/anuncios/${(await numDe(x.id))}`, null)).status).toBe(200);
    const nt = await h(A, 'GET', '/api/notificacoes', dono);
    expect(ListaNotificacoes.safeParse(nt.json).success).toBe(true);
    const apr = (nt.json.itens as Array<{ id: string; tipo: string; lida: boolean }>).find((i) => i.tipo === 'anuncio_aprovado')!;
    expect(apr.lida).toBe(false);
    expect((await h(B, 'POST', '/api/notificacoes/lidas', mod1, { ids: [apr.id] })).status).toBe(204);   // de outra pessoa: nada marcado
    expect((await h(A, 'GET', '/api/notificacoes', dono)).json.itens.find((i: { id: string }) => i.id === apr.id).lida).toBe(false);
    expect((await h(B, 'POST', '/api/notificacoes/lidas', dono, { ids: [apr.id] })).status).toBe(204);
    expect((await h(A, 'GET', '/api/notificacoes', dono)).json.itens.find((i: { id: string }) => i.id === apr.id).lida).toBe(true);
    expect((await h(A, 'POST', '/api/notificacoes/lidas', dono, { ids: [] })).status).toBe(400);
    expect((await h(A, 'GET', '/api/notificacoes', mod1)).json.itens.some((i: { id: string }) => i.id === apr.id)).toBe(false);
    // o moderador não aprova o próprio anúncio
    const meu = await pendente(mod1);
    const proprio = await aprovar(A, mod1, meu);
    expect(proprio.status).toBe(403);
    expect(await estadoAnuncio(meu.id)).toBe('pendente');
    expect((await aprovar(B, mod2, meu)).status).toBe(200);
  });

  it('duas decisões simultâneas (duas instâncias): uma vale, a outra JA_DECIDIDO; um só aviso', async () => {
    const x = await pendente(dono, { titulo: 'Disputa de decisao ficticia' });
    const [r1, r2] = await Promise.all([aprovar(A, mod1, x), h(B, 'POST', `/api/moderacao/anuncios/${x.id}/decisao`, mod2, { acao: 'recusar', versao: x.versao, motivo: 'abuso' })]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect([r1, r2].find((r) => r.status === 409)!.json.erro?.codigo).toBe('JA_DECIDIDO');
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.decisao WHERE alvo_id = $1`, [x.id])).rows[0].n)).toBe(1);
  });
});

describe('denúncia: conflito de interesse, 3ª denúncia, venda e perfil', () => {
  it('3ª conta distinta pausa e avisa; fila com denuncias_no_alvo; denunciante oculto; duplicada, própria e avaliação (404); moderador denunciante não decide', async () => {
    const an = await ativo(dono, mod1);
    const den = (p: Pessoa, bff = A) => h(bff, 'POST', '/api/denuncias', p, { alvo_tipo: 'anuncio', alvo_id: an.id, motivo: 'fraude', texto: 'parece suspeita' });
    expect((await den(d1)).status).toBe(202);
    expect((await den(d1)).json.erro?.codigo).toBe('DENUNCIA_DUPLICADA');
    expect((await h(A, 'POST', '/api/denuncias', dono, { alvo_tipo: 'anuncio', alvo_id: an.id, motivo: 'fraude' })).json.erro?.codigo).toBe('CASO_PROPRIO');
    expect((await h(A, 'POST', '/api/denuncias', d1, { alvo_tipo: 'avaliacao', alvo_id: crypto.randomUUID(), motivo: 'abuso' })).json.erro?.codigo).toBe('NAO_ENCONTRADO');
    expect((await h(A, 'POST', '/api/denuncias', d1, { alvo_tipo: 'anuncio', alvo_id: an.id, motivo: 'livre' })).status).toBe(400);
    expect((await h(A, 'POST', '/api/denuncias', null, { alvo_tipo: 'anuncio', alvo_id: an.id, motivo: 'abuso' })).status).toBe(401);
    expect((await h(A, 'POST', '/api/denuncias', d1, { alvo_tipo: 'anuncio', alvo_id: an.id, motivo: 'abuso' }, { 'idempotency-key': 'nao-uuid' })).status).toBe(400);
    expect((await den(mod2, B)).status).toBe(202);                       // moderador denuncia: conta como 2ª conta distinta
    expect(await estadoAnuncio(an.id)).toBe('ativo');
    expect((await den(d2, B)).status).toBe(202);                         // 3ª: pausa
    expect(await estadoAnuncio(an.id)).toBe('pausado');
    expect((await h(B, 'GET', `/api/anuncios/${(await numDe(an.id))}`, null)).status).toBe(404);
    const nt = await h(A, 'GET', '/api/notificacoes', dono);
    expect(nt.json.itens.map((i: { tipo: string }) => i.tipo)).toContain('anuncio_pausado_denuncia');
    const fila = await h(A, 'GET', '/api/moderacao/denuncias?limite=50', mod1);
    const meus = (fila.json.itens as Array<{ id: string; alvo_id: string; denuncias_no_alvo: number }>).filter((i) => i.alvo_id === an.id);
    expect(meus).toHaveLength(3);
    expect(meus.every((i) => i.denuncias_no_alvo === 3)).toBe(true);
    const dtl = await h(A, 'GET', `/api/moderacao/denuncias/${meus[0]!.id}`, mod1);
    expect(dtl.status, dtl.texto).toBe(200);
    expect(dtl.json.versao).toBeGreaterThanOrEqual(1);
    const dadosD = { resultado: 'procedente', acao: 'remover_anuncio', motivo: 'fraude', justificativa: 'Fraude confirmada nas fotos', versao: dtl.json.versao };
    // mod2 denunciou: não decide, nem sobre a denúncia nem sobre o anúncio
    expect((await h(B, 'POST', `/api/moderacao/denuncias/${meus[0]!.id}/decisao`, mod2, dadosD)).json.erro?.codigo).toBe('CASO_PROPRIO');
    expect((await h(B, 'POST', `/api/moderacao/anuncios/${an.id}/decisao`, mod2, { acao: 'remover', versao: dtl.json.versao, motivo: 'fraude' })).json.erro?.codigo).toBe('CASO_PROPRIO');
    expect((await h(A, 'POST', `/api/moderacao/denuncias/${meus[0]!.id}/decisao`, mod1, { ...dadosD, acao: 'suspender_conta' })).status).toBe(400);
    expect((await h(A, 'POST', `/api/moderacao/denuncias/${meus[0]!.id}/decisao`, mod1, { ...dadosD, versao: dtl.json.versao + 3 })).json.erro?.codigo).toBe('VERSAO_ALTERADA');
    const [r1, r2] = await Promise.all([h(A, 'POST', `/api/moderacao/denuncias/${meus[0]!.id}/decisao`, mod1, dadosD), h(B, 'POST', `/api/moderacao/denuncias/${meus[0]!.id}/decisao`, adm1, dadosD)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(await estadoAnuncio(an.id)).toBe('removido');
    // ninguém do lado do dono ou do público vê quem denunciou
    const txt = JSON.stringify([nt.json, (await h(A, 'GET', `/api/meus-anuncios/${an.id}`, dono)).json, dtl.json, fila.json]);
    for (const p of [d1, d2, mod2]) expect(txt).not.toContain(p.id);
  });

  it('denúncia x venda: 3ª denúncia primeiro bloqueia a venda; denúncia de perfil (conta) entra na fila e a conta continua ativa', async () => {
    const an = await ativo(dono, mod1);
    for (const [p, b] of [[d1, A], [d2, B], [d3, A]] as Array<[Pessoa, Bff]>) expect((await h(b, 'POST', '/api/denuncias', p, { alvo_tipo: 'anuncio', alvo_id: an.id, motivo: 'abuso' })).status).toBe(202);
    const vender = await h(A, 'POST', `/api/meus-anuncios/${an.id}/acoes`, dono, { acao: 'vender', versao: (await h(A, 'GET', `/api/meus-anuncios/${an.id}`, dono)).json.versao });
    expect(vender.status).toBe(409);
    expect(await estadoAnuncio(an.id)).toBe('pausado');
    expect((await h(A, 'POST', '/api/denuncias', d1, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'abuso' })).status).toBe(202);
    expect((await h(A, 'POST', '/api/denuncias', d1, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'abuso' })).json.erro?.codigo).toBe('DENUNCIA_DUPLICADA');
    expect((await h(A, 'POST', '/api/denuncias', alvo, { alvo_tipo: 'conta', alvo_id: alvo.id, motivo: 'abuso' })).json.erro?.codigo).toBe('CASO_PROPRIO');
    const f = (await h(A, 'GET', '/api/moderacao/denuncias?limite=50', mod1)).json.itens as Array<{ id: string; alvo_tipo: string; alvo_id: string }>;
    const dc = f.find((i) => i.alvo_id === alvo.id)!;
    expect(dc.alvo_tipo).toBe('conta');
    const dd = await h(A, 'GET', `/api/moderacao/denuncias/${dc.id}`, mod1);
    expect(dd.json.versao).toBe(await versaoConta(alvo.id));        // versão da conta, não nula
    const ok = await h(A, 'POST', `/api/moderacao/denuncias/${dc.id}/decisao`, mod1, { resultado: 'improcedente', motivo: 'outro', justificativa: 'Sem indício de irregularidade', versao: dd.json.versao });
    expect(ok.status, ok.texto).toBe(200);
  });
});

describe('contestação: moderador diferente, 30 dias, moderador único', () => {
  it('recusa → decisões do dono → contestar (texto curto 400, duplicada 409) → mesmo moderador recusado → outro restaura; acima de 30 dias 409', async () => {
    const x = await pendente(dono, { titulo: 'Recusada e contestada ficticia' });
    const rec = await h(A, 'POST', `/api/moderacao/anuncios/${x.id}/decisao`, mod1, { acao: 'recusar', versao: x.versao, motivo: 'fotos_insuficientes', nota: 'Falta o reverso' });
    expect(rec.status, rec.texto).toBe(200);
    const dec = await h(B, 'GET', '/api/decisoes', dono);
    expect(dec.status, dec.texto).toBe(200);
    const di = (dec.json.itens as Array<{ id: string; tipo: string; contestada: boolean; alvo_resumo: string }>).find((i) => i.alvo_resumo.includes('Recusada e contestada'))!;
    expect([di.tipo, di.contestada]).toEqual(['recusa', false]);
    expect(JSON.stringify(dec.json)).not.toContain(mod1.id);
    expect((await h(B, 'GET', '/api/decisoes', comum)).json.itens.some((i: { id: string }) => i.id === di.id)).toBe(false);
    expect((await h(B, 'POST', '/api/contestacoes', comum, { decisao_id: di.id, texto: 'Esta decisão não é minha' })).json.erro?.codigo).toBe('NAO_ENCONTRADO');
    expect((await h(B, 'POST', '/api/contestacoes', dono, { decisao_id: di.id, texto: 'curto' })).status).toBe(400);
    const ct = await h(B, 'POST', '/api/contestacoes', dono, { decisao_id: di.id, texto: 'Anexei o reverso, peço nova análise' });
    expect(ct.status, ct.texto).toBe(201);
    expect((await h(A, 'POST', '/api/contestacoes', dono, { decisao_id: di.id, texto: 'Tentando de novo a mesma coisa' })).json.erro?.codigo).toBe('CONTESTACAO_DUPLICADA');
    expect((await h(A, 'GET', '/api/contestacoes', dono)).json.itens[0]).toMatchObject({ id: ct.json.id, estado: 'aberta' });
    const dt = await h(A, 'GET', `/api/moderacao/contestacoes/${ct.json.id}`, mod2);
    expect(dt.status, dt.texto).toBe(200);
    expect(dt.json.decisor_anterior_e_voce).toBe(false);
    const j = { resultado: 'procedente', acao: 'restaurar', motivo: 'outro', justificativa: 'Reverso conferido, restaurar', versao: dt.json.versao };
    expect((await h(A, 'POST', `/api/moderacao/contestacoes/${ct.json.id}/decisao`, mod1, j)).json.erro?.codigo).toBe('MODERADOR_DIFERENTE_OBRIGATORIO');
    expect((await h(B, 'POST', `/api/moderacao/contestacoes/${ct.json.id}/decisao`, mod2, { ...j, versao: dt.json.versao + 1 })).json.erro?.codigo).toBe('VERSAO_ALTERADA');
    expect((await h(B, 'POST', `/api/moderacao/contestacoes/${ct.json.id}/decisao`, mod2, { ...j, acao: 'manter' })).status).toBe(400);
    const ok = await h(B, 'POST', `/api/moderacao/contestacoes/${ct.json.id}/decisao`, mod2, j);
    expect(ok.status, ok.texto).toBe(200);
    expect(await estadoAnuncio(x.id)).toBe('ativo');
    expect((await h(A, 'GET', '/api/contestacoes', dono)).json.itens[0].estado).toBe('procedente');
    expect((await h(A, 'POST', `/api/moderacao/contestacoes/${ct.json.id}/decisao`, mod2, j)).json.erro?.codigo).toBe('JA_DECIDIDO');
    // acima de 30 dias: 409; com 29 dias ainda vale
    const y = await pendente(dono, { titulo: 'Recusada e velha ficticia' });
    await h(A, 'POST', `/api/moderacao/anuncios/${y.id}/decisao`, mod1, { acao: 'recusar', versao: y.versao, motivo: 'abuso' });
    const dy = (await h(A, 'GET', '/api/decisoes', dono)).json.itens.find((i: { alvo_resumo: string }) => i.alvo_resumo.includes('Recusada e velha'));
    await decisaoEm('id = $1', `now() - interval '31 days'`, [dy.id]);
    expect((await h(A, 'POST', '/api/contestacoes', dono, { decisao_id: dy.id, texto: 'Fora do prazo de trinta dias' })).json.erro?.codigo).toBe('PRAZO_CONTESTACAO_EXPIRADO');
    await decisaoEm('id = $1', `now() - interval '29 days'`, [dy.id]);
    expect((await h(A, 'POST', '/api/contestacoes', dono, { decisao_id: dy.id, texto: 'Dentro do prazo de trinta dias' })).status).toBe(201);
  });

  it('moderador único: antes de 24 h 409 ESPERA_24H; depois, vale com a marca e o aviso ao dono', async () => {
    await semPapeis();
    await papel(mod1, 'moderador'); await papel(adm1, 'admin');
    await a.adm.query(`DELETE FROM balcao.papel WHERE conta_id = $1`, [adm1.id]);   // só o mod1 restou
    const x = await pendente(dono, { titulo: 'Moderador unico ficticia' });
    await h(A, 'POST', `/api/moderacao/anuncios/${x.id}/decisao`, mod1, { acao: 'recusar', versao: x.versao, motivo: 'abuso' });
    const di = (await h(A, 'GET', '/api/decisoes', dono)).json.itens.find((i: { alvo_resumo: string }) => i.alvo_resumo.includes('Moderador unico'));
    const ct = await h(A, 'POST', '/api/contestacoes', dono, { decisao_id: di.id, texto: 'Peço revisão do caso recusado' });
    const dt = await h(A, 'GET', `/api/moderacao/contestacoes/${ct.json.id}`, mod1);
    const j = { resultado: 'improcedente', motivo: 'outro', justificativa: 'Mantida a recusa após revisão', versao: dt.json.versao };
    expect((await h(A, 'POST', `/api/moderacao/contestacoes/${ct.json.id}/decisao`, mod1, j)).json.erro?.codigo).toBe('ESPERA_24H');
    await decisaoEm('id = $1', `now() - interval '25 hours'`, [di.id]);
    const ok = await h(B, 'POST', `/api/moderacao/contestacoes/${ct.json.id}/decisao`, mod1, j);
    expect(ok.status, ok.texto).toBe(200);
    expect(ok.json.revisao_sem_segundo_moderador).toBe(true);
    expect((await h(A, 'GET', '/api/notificacoes', dono)).json.itens.map((i: { tipo: string }) => i.tipo)).toContain('revisao_sem_segundo_moderador');
    await papel(mod2, 'moderador'); await papel(adm1, 'admin');
  });
});

describe('sanções e A28: motivo e prazo só para a própria pessoa e para a moderação', () => {
  it('suspensão exige motivo e prazo; antes do prazo segue suspensa, depois volta; contesta, não publica nem denuncia; moderação lista e encerra', async () => {
    const S = (p: Pessoa, corpo: unknown, id = alvo.id, bff = A) => h(bff, 'POST', `/api/moderacao/contas/${id}/sancoes`, p, corpo);
    expect((await S(mod1, { tipo: 'suspensao', motivo: 'fraude' })).status).toBe(400);
    expect((await S(mod1, { tipo: 'suspensao', fim: FIM() })).status).toBe(400);
    expect((await S(mod1, { tipo: 'suspensao', motivo: 'texto livre', fim: FIM() })).status).toBe(400);
    expect((await S(mod1, { tipo: 'banimento', motivo: 'fraude', fim: FIM() })).status).toBe(400);
    expect((await S(mod1, { tipo: 'banimento', motivo: 'fraude' })).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await S(mod1, { tipo: 'suspensao', motivo: 'abuso', fim: FIM() }, mod1.id)).json.erro?.codigo).toBe('CASO_PROPRIO');
    expect((await S(mod1, { tipo: 'suspensao', motivo: 'abuso', fim: FIM() }, adm1.id)).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.sancao WHERE conta_id = $1`, [alvo.id])).rows[0].n)).toBe(0);
    const outroAn = await ativo(alvo, mod1);
    const s = await S(mod1, { tipo: 'suspensao', motivo: 'fraude', fim: FIM() });
    expect(s, s.texto).toMatchObject({ status: 201, json: { tipo: 'suspensao', encerrada: false } });
    expect(await estadoAnuncio(outroAn.id)).toBe('pausado');
    expect((await S(mod2, { tipo: 'suspensao', motivo: 'abuso', fim: FIM() }, alvo.id, B)).json.erro?.codigo).toBe('CONFLITO');
    // só a própria pessoa e a moderação veem motivo e prazo
    const minha = await sessao(B, alvo);
    expect(minha.json.suspensao).toMatchObject({ motivo: 'fraude' });
    // GET /conta mostra o mesmo motivo e prazo (A28; antes vinha sempre null)
    const conta = await http(B.url, 'GET', '/api/conta', { cookie: alvo.cookie, csrf: alvo.csrf, ip: novoIp() });
    expect(conta.json.suspensao).toEqual(minha.json.suspensao);
    expect(JSON.stringify((await http(B.url, 'GET', '/api/conta', { cookie: comum.cookie, csrf: comum.csrf, ip: novoIp() })).json)).not.toContain('fraude');
    expect(JSON.stringify((await sessao(B, comum)).json)).not.toContain('fraude');
    expect(JSON.stringify((await h(B, 'GET', `/api/anuncios/${(await numDe(outroAn.id))}`, null)).json)).not.toContain('fraude');
    expect(JSON.stringify((await h(B, 'GET', '/api/moderacao/sancoes', comum)).json)).not.toContain('fraude');
    const lista = await h(A, 'GET', '/api/moderacao/sancoes?estado=ativa&limite=50', mod2);
    const item = lista.json.itens.find((i: { conta_id: string }) => i.conta_id === alvo.id);
    expect(item).toMatchObject({ motivo: 'fraude', tipo: 'suspensao', encerrada_em: null });
    expect(JSON.stringify(lista.json)).not.toContain(mod1.id);
    // suspensa: não publica, não denuncia; contesta
    expect((await h(B, 'POST', '/api/meus-anuncios', alvo, DADOS)).json.erro?.codigo).toBe('CONTA_SUSPENSA');
    expect((await h(B, 'POST', '/api/denuncias', alvo, { alvo_tipo: 'conta', alvo_id: comum.id, motivo: 'abuso' })).json.erro?.codigo).toBe('CONTA_SUSPENSA');
    const di = (await h(B, 'GET', '/api/decisoes', alvo)).json.itens.find((i: { tipo: string }) => i.tipo === 'suspensao');
    expect(di.alvo_tipo).toBe('conta');
    expect((await h(B, 'POST', '/api/contestacoes', alvo, { decisao_id: di.id, texto: 'Não fui eu, peço revisão' })).status).toBe(201);
    // relógio: 1 s antes segue suspensa; depois volta, sem motivo
    await a.adm.query(`UPDATE balcao.sancao SET inicio = now() - interval '2 hours', fim = now() + interval '1 second' WHERE conta_id = $1 AND encerrada_em IS NULL`, [alvo.id]);
    expect((await sessao(B, alvo)).json.suspensao).not.toBeNull();
    await a.adm.query(`UPDATE balcao.sancao SET fim = now() - interval '1 second' WHERE conta_id = $1 AND encerrada_em IS NULL`, [alvo.id]);
    const depois = await sessao(B, alvo);
    expect(depois.json.suspensao).toBeNull();
    expect(JSON.stringify(depois.json)).not.toContain('fraude');
    expect((await h(A, 'GET', '/api/moderacao/sancoes?estado=encerrada&limite=50', mod1)).json.itens.find((i: { conta_id: string }) => i.conta_id === alvo.id).encerrada_motivo).toBe('prazo');
  });

  it('encerrar sanção: versão, JA_DECIDIDO, caso próprio, banimento só admin; encerramento manual reintegra', async () => {
    const vitima = await pessoa(A, 'Vitima Ficticia');
    expect((await h(A, 'POST', `/api/moderacao/contas/${vitima.id}/sancoes`, mod1, { tipo: 'suspensao', motivo: 'abuso', fim: FIM(600) })).status).toBe(201);
    const l = (await h(A, 'GET', '/api/moderacao/sancoes?estado=ativa&limite=50', mod2)).json.itens.find((i: { conta_id: string }) => i.conta_id === vitima.id);
    const E = (p: Pessoa, corpo: unknown, id = l.id, bff = B) => h(bff, 'POST', `/api/moderacao/sancoes/${id}/encerrar`, p, corpo);
    expect((await E(comum, { motivo: 'Revisão do caso', versao: l.versao })).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await E(mod2, { motivo: 'curt', versao: l.versao })).status).toBe(400);
    expect((await E(mod2, { motivo: 'Revisão do caso', versao: l.versao + 1 })).json.erro?.codigo).toBe('VERSAO_ALTERADA');
    const [r1, r2] = await Promise.all([E(mod2, { motivo: 'Revisão do caso', versao: l.versao }), E(adm1, { motivo: 'Revisão do caso', versao: l.versao }, l.id, A)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect([r1, r2].find((r) => r.status === 409)!.json.erro?.codigo).toBe('JA_DECIDIDO');
    expect([r1, r2].find((r) => r.status === 200)!.json).toMatchObject({ encerrada: true, tipo: 'suspensao' });
    expect(JSON.stringify((await sessao(A, vitima)).json.suspensao)).toBe('null');
    // banimento: só admin aplica e só admin encerra
    const banido = await pessoa(B, 'Banido Ficticio');
    expect((await h(A, 'POST', `/api/moderacao/contas/${banido.id}/sancoes`, adm1, { tipo: 'banimento', motivo: 'fraude' })).json).toMatchObject({ tipo: 'banimento', fim: null });
    const lb = (await h(A, 'GET', '/api/moderacao/sancoes?estado=ativa&limite=50', mod1)).json.itens.find((i: { conta_id: string }) => i.conta_id === banido.id);
    expect((await E(mod1, { motivo: 'Revisão do caso', versao: lb.versao }, lb.id)).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await E(adm1, { motivo: 'Revisão do caso', versao: lb.versao }, lb.id)).status).toBe(200);
    // caso próprio: moderador suspenso não encerra a própria sanção (perde o papel enquanto suspenso)
    const m3 = await pessoa(A, 'Moderador Tres'); await papel(m3, 'moderador');
    await h(A, 'POST', `/api/moderacao/contas/${m3.id}/sancoes`, adm1, { tipo: 'suspensao', motivo: 'abuso', fim: FIM(600) });
    const lm = (await h(A, 'GET', '/api/moderacao/sancoes?estado=ativa&limite=50', mod1)).json.itens.find((i: { conta_id: string }) => i.conta_id === m3.id);
    expect((await E(m3, { motivo: 'Revisão do caso', versao: lm.versao }, lm.id)).status).toBe(403);
    expect((await E(mod1, { motivo: 'Revisão do caso', versao: lm.versao }, crypto.randomUUID())).status).toBe(404);
  });
});

describe('papéis (só admin; reautenticação)', () => {
  it('PUT/DELETE exigem reautenticação; moderador não concede; conceder, ver, retirar; último admin protegido; motivo curto 400', async () => {
    const novo = await pessoa(A, 'Candidata Ficticia');
    const base = `/api/admin/papeis/${novo.id}/moderador`;
    expect((await h(A, 'GET', base, adm1)).json).toMatchObject({ conta_id: novo.id, papel: 'moderador', concedido: false, concedido_em: null });
    expect((await h(A, 'PUT', base, adm1, { motivo: 'Confiança no trabalho' })).json.erro?.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    expect((await h(A, 'PUT', base, mod1, { motivo: 'Confiança no trabalho' })).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    const re = await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: adm1.cookie, csrf: adm1.csrf, corpo: { senha: SENHA }, ip: novoIp() });
    expect(re.status, re.texto).toBe(200);
    adm1 = { ...adm1, cookie: cookieDe(re) ?? adm1.cookie, csrf: re.json.csrf };
    expect((await h(B, 'PUT', base, adm1, { motivo: 'abc' })).status).toBe(400);
    expect((await h(B, 'PUT', `/api/admin/papeis/${novo.id}/dono`, adm1, { motivo: 'Confiança no trabalho' })).status).toBe(400);
    const ok = await h(B, 'PUT', base, adm1, { motivo: 'Confiança no trabalho' });
    expect(ok.status, ok.texto).toBe(200);
    expect(ok.json).toMatchObject({ conta_id: novo.id, papel: 'moderador', concedido: true });
    expect((await h(A, 'GET', base, adm1)).json.concedido).toBe(true);
    // a sessão antiga caiu (papel novo): entra de novo e já modera
    expect((await h(A, 'GET', '/api/moderacao/anuncios', novo)).status).toBe(401);
    const e = await entrar(A, novo.email);
    const nova = { ...novo, cookie: e.cookie, csrf: e.csrf };
    expect((await h(A, 'GET', '/api/moderacao/anuncios', nova)).status).toBe(200);
    expect((await h(A, 'GET', '/api/notificacoes', nova)).json.itens.map((i: { tipo: string }) => i.tipo)).toContain('papel_concedido');
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'papel.conceder' AND alvo_id = $1`, [novo.id])).rows[0].n)).toBe(1);
    expect((await h(A, 'DELETE', base, adm1)).status).toBe(204);
    expect((await h(A, 'GET', base, adm1)).json.concedido).toBe(false);
    // último admin
    await a.adm.query(`DELETE FROM balcao.papel WHERE papel = 'admin' AND conta_id <> $1`, [adm1.id]);
    expect((await h(A, 'DELETE', `/api/admin/papeis/${adm1.id}/admin`, adm1)).json.erro?.codigo).toBe('ULTIMO_ADMIN');
    expect((await h(A, 'GET', `/api/admin/papeis/${adm1.id}/admin`, adm1)).json.concedido).toBe(true);
  });
});

describe('varredura: nenhuma resposta traz contato', () => {
  it('nenhum e-mail, telefone ou link de contato nas respostas de moderação, denúncia, contestação, sanções, papéis e avisos', async () => {
    expect(capturadas.length).toBeGreaterThan(50);
    const txt = capturadas.map((r) => r.texto).join('\n')
      .replace(/e=\d+&(amp;)?a=[\w-]+/g, '').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>');
    for (const p of [dono, comum, mod1, mod2, adm1, d1, d2, d3, alvo]) expect(txt).not.toContain(p.email);
    expect(txt).not.toMatch(/wa\.me|whatsapp|@[a-z0-9-]+\.[a-z]{2,}|\+?\d{10,}/i);
  });
});
