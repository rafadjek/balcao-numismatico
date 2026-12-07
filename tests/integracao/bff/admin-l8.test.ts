import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Auditoria, ConfigAtualizada, DadoContatoPedido } from '@balcao/shared/contratos';
import { ORIGEM, SENHA, cookieDe, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/**
 * L8 (0190): as três rotas do M1 que faltavam no BFF, com HTTP real e banco real.
 * - POST /moderacao/contas/:id/dados-contato: único caminho da moderação que devolve dado pessoal.
 * - GET /admin/auditoria e PATCH /admin/config/:nome.
 */
let a: Ambiente; let A: Bff;
interface Pessoa { id: string; email: string; cookie: string; csrf: string }
let vend: Pessoa; let denunciante: Pessoa; let mod: Pessoa; let mod2: Pessoa; let adm: Pessoa; let estranho: Pessoa;
const TEL = '+5511912345678';
let anuncioId = ''; let denunciaId = '';
let seq = 0;
const JPEG = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`l8-${++seq}-${crypto.randomUUID()}`)]);
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 100 Réis ficticia', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 5000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'Império', denominacao: '100 Réis', ano: 1870, material: 'Cobre', conservacao: 'BC' } };
const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };

const pessoa = async (nome: string): Promise<Pessoa> => {
  const c = await criarConta(a, A, nome);
  const e = await entrar(A, c.email, c.senha);
  return { id: c.id, email: c.email, cookie: e.cookie, csrf: e.csrf };
};
const h = (metodo: string, caminho: string, p: Pessoa | null, corpo?: unknown): Promise<Resp> =>
  http(A.url, metodo, caminho, { ...(p ? { cookie: p.cookie, csrf: p.csrf } : {}), ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}) });
async function reautenticar(p: Pessoa): Promise<Pessoa> {
  const re = await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: p.cookie, csrf: p.csrf, corpo: { senha: SENHA }, ip: novoIp() });
  expect(re.status, re.texto).toBe(200);
  return { ...p, cookie: cookieDe(re) ?? p.cookie, csrf: re.json.csrf as string };
}
async function foto(p: Pessoa): Promise<string> {
  const r = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: { origin: ORIGEM, 'content-type': 'image/jpeg', 'x-ip-teste': novoIp(), cookie: p.cookie, 'x-csrf': p.csrf }, body: JPEG() });
  const t = await r.text();
  expect(r.status, t).toBe(201);
  return (JSON.parse(t) as { id: string }).id;
}
const pedir = (p: Pessoa, conta: string, corpo: Record<string, unknown>): Promise<Resp> => h('POST', `/api/moderacao/contas/${conta}/dados-contato`, p, corpo);

beforeAll(async () => {
  a = await montarAmbiente({ publicacaoAutomatica: false });
  A = await a.criarBff();
  vend = await pessoa('Vendedor Ficticio'); denunciante = await pessoa('Denunciante Ficticio'); estranho = await pessoa('Estranho Ficticio');
  mod = await pessoa('Moderador Ficticio'); mod2 = await pessoa('Moderador Dois'); adm = await pessoa('Admin Ficticio');
  await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador'), ($2, 'moderador'), ($3, 'admin')`, [mod.id, mod2.id, adm.id]);
  vend = await reautenticar(vend);
  const ct = await h('PUT', '/api/conta/contato', vend, { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' });
  expect(ct.status, ct.texto).toBe(200);
  // anúncio ativo do vendedor e uma denúncia contra ele (o caso)
  const c = await h('POST', '/api/meus-anuncios', vend, DADOS);
  const f1 = await foto(vend); const f2 = await foto(vend);
  const e = await h('PUT', `/api/meus-anuncios/${c.json.id}`, vend, { ...DADOS, versao: c.json.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  const env = await h('POST', `/api/meus-anuncios/${c.json.id}/acoes`, vend, { acao: 'enviar', versao: e.json.versao });
  const ap = await h('POST', `/api/moderacao/anuncios/${c.json.id}/decisao`, mod2, { acao: 'aprovar', versao: env.json.versao, checklist: CHK });
  expect(ap.status, ap.texto).toBe(200);
  anuncioId = c.json.id as string;
  const dn = await h('POST', '/api/denuncias', denunciante, { alvo_tipo: 'anuncio', alvo_id: anuncioId, motivo: 'fraude', texto: 'Pediu pagamento por fora.' });
  expect(dn.status, dn.texto).toBe(202);
  denunciaId = String((await a.adm.query(`SELECT id FROM balcao.denuncia WHERE alvo_id = $1`, [anuncioId])).rows[0].id);
}, 300_000);
afterAll(async () => { await a?.encerrar(); });

describe('POST /moderacao/contas/:id/dados-contato', () => {
  it('exige reautenticação e papel de moderador; comum e sem sessão são recusados', async () => {
    const corpo = { caso_id: denunciaId, motivo: 'Denúncia de fraude exige contato.', dado: 'email' };
    expect((await pedir(mod, vend.id, corpo)).json.erro?.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    expect((await pedir(estranho, vend.id, corpo)).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await pedir(denunciante, vend.id, corpo)).status).toBe(403);
    expect((await h('POST', `/api/moderacao/contas/${vend.id}/dados-contato`, null, corpo)).status).toBe(401);
  });

  it('devolve o e-mail de login e o telefone do denunciado, com no-store, e registra na auditoria sem o dado', async () => {
    mod = await reautenticar(mod);
    const em = await pedir(mod, vend.id, { caso_id: denunciaId, motivo: 'Denúncia de fraude exige contato.', dado: 'email' });
    expect(em.status, em.texto).toBe(200);
    expect(DadoContatoPedido.parse(em.json)).toEqual({ dado: 'email', valor: vend.email, restantes_hoje: 9 });
    expect(em.headers.get('cache-control')).toBe('no-store');
    const tel = await pedir(mod, vend.id, { caso_id: denunciaId, motivo: 'Denúncia de fraude exige contato.', dado: 'telefone' });
    expect(tel.status, tel.texto).toBe(200);
    expect(tel.json).toEqual({ dado: 'telefone', valor: TEL, restantes_hoje: 8 });
    // também do denunciante (parte do caso)
    const dEm = await pedir(mod, denunciante.id, { caso_id: denunciaId, motivo: 'Confirmar o relato da denúncia.', dado: 'email' });
    expect(dEm.json.valor).toBe(denunciante.email);
    const aud = (await a.adm.query(`SELECT ator_id, acao, alvo_tipo, alvo_id, depois::text AS depois FROM balcao.auditoria WHERE acao = 'conta.dados_contato' ORDER BY em`)).rows;
    expect(aud).toHaveLength(3);
    expect(aud[0]).toMatchObject({ ator_id: mod.id, alvo_tipo: 'denuncia', alvo_id: denunciaId });
    expect(JSON.parse(aud[1].depois)).toEqual({ tipo: 'telefone', conta_id: vend.id });
    const tudo = JSON.stringify(aud);
    expect(tudo).not.toContain(vend.email); expect(tudo).not.toContain('912345678');
    // o motivo fica registrado (spec, seção 2), numa tabela própria ligada à linha da auditoria
    const mot = (await a.adm.query(`SELECT p.motivo, p.moderador_id FROM balcao.pedido_dado_contato p JOIN balcao.auditoria x ON x.id = p.auditoria_id ORDER BY p.em`)).rows;
    expect(mot.map((m) => m.motivo)).toEqual(['Denúncia de fraude exige contato.', 'Denúncia de fraude exige contato.', 'Confirmar o relato da denúncia.']);
    expect(mot.every((m) => m.moderador_id === mod.id)).toBe(true);
    expect(JSON.stringify(A.log)).not.toContain(vend.email);
  });

  it('conta fora do caso, caso inexistente e telefone que não existe dão 404; caso próprio dá 403', async () => {
    expect((await pedir(mod, estranho.id, { caso_id: denunciaId, motivo: 'Tentativa fora do caso.', dado: 'email' })).status).toBe(404);
    expect((await pedir(mod, vend.id, { caso_id: crypto.randomUUID(), motivo: 'Caso que não existe.', dado: 'email' })).status).toBe(404);
    expect((await pedir(mod, denunciante.id, { caso_id: denunciaId, motivo: 'Denunciante sem telefone.', dado: 'telefone' })).status).toBe(404);
    expect((await pedir(mod, mod.id, { caso_id: denunciaId, motivo: 'Meus próprios dados.', dado: 'email' })).json.erro?.codigo).toBe('CASO_PROPRIO');
    // moderador que é o denunciante do caso
    const dn = await h('POST', '/api/denuncias', mod2, { alvo_tipo: 'anuncio', alvo_id: anuncioId, motivo: 'abuso' });
    expect(dn.status, dn.texto).toBe(202);
    const caso2 = String((await a.adm.query(`SELECT id FROM balcao.denuncia WHERE denunciante_id = $1`, [mod2.id])).rows[0].id);
    mod2 = await reautenticar(mod2);
    expect((await pedir(mod2, vend.id, { caso_id: caso2, motivo: 'Denúncia que eu mesmo fiz.', dado: 'email' })).json.erro?.codigo).toBe('CASO_PROPRIO');
    // contestação: quem decidiu o caso contestado é parte; outro moderador pode pedir
    const c = await h('POST', '/api/meus-anuncios', vend, { ...DADOS, titulo: 'Moeda para recusa ficticia' });
    const f1 = await foto(vend); const f2 = await foto(vend);
    const e = await h('PUT', `/api/meus-anuncios/${c.json.id}`, vend, { ...DADOS, titulo: 'Moeda para recusa ficticia', versao: c.json.versao, declaracao_itens_proibidos: true,
      fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
    const env = await h('POST', `/api/meus-anuncios/${c.json.id}/acoes`, vend, { acao: 'enviar', versao: e.json.versao });
    const rec = await h('POST', `/api/moderacao/anuncios/${c.json.id}/decisao`, mod, { acao: 'recusar', versao: env.json.versao, motivo: 'fotos_insuficientes' });
    expect(rec.status, rec.texto).toBe(200);
    const di = ((await h('GET', '/api/decisoes', vend)).json.itens as Array<{ id: string; alvo_resumo: string }>).find((i) => i.alvo_resumo.includes('recusa ficticia'))!;
    const ct = await h('POST', '/api/contestacoes', vend, { decisao_id: di.id, texto: 'As fotos estavam corretas e nítidas.' });
    expect(ct.status, ct.texto).toBe(201);
    const caso3 = ct.json.id as string;
    expect((await pedir(mod, vend.id, { caso_id: caso3, motivo: 'Contestação da minha decisão.', dado: 'email' })).json.erro?.codigo).toBe('CASO_PROPRIO');
    expect((await pedir(mod2, vend.id, { caso_id: caso3, motivo: 'Analisar a contestação.', dado: 'email' })).json.valor).toBe(vend.email);
    // id da conta em maiúsculas: mesma resposta (sem gastar cota à toa com erro)
    const mai = await pedir(mod2, vend.id.toUpperCase(), { caso_id: caso3, motivo: 'Analisar a contestação.', dado: 'email' });
    expect(mai.status, mai.texto).toBe(200);
    expect(mai.json.valor).toBe(vend.email);
    expect((await pedir(mod, vend.id, { caso_id: denunciaId, motivo: 'abc', dado: 'email' })).status).toBe(400);
    expect((await pedir(mod, vend.id, { caso_id: denunciaId, motivo: 'Dado que não existe.', dado: 'cpf' })).status).toBe(400);
  });

  it('denúncia contra conta e contra avaliação: só as partes do caso (conta denunciada, autor da avaliação, denunciante)', async () => {
    // moderador novo, para não gastar a cota de 10/dia que o teste seguinte mede
    let mod3 = await pessoa('Moderador Tres');
    await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [mod3.id]);
    mod3 = await reautenticar(mod3);
    const comprador = await pessoa('Comprador Ficticio');
    // conta: o denunciante denuncia a conta do comprador
    const dc = await h('POST', '/api/denuncias', denunciante, { alvo_tipo: 'conta', alvo_id: comprador.id, motivo: 'abuso', texto: 'Mensagens ofensivas no contato.' });
    expect(dc.status, dc.texto).toBe(202);
    const casoConta = String((await a.adm.query(`SELECT id FROM balcao.denuncia WHERE alvo_tipo = 'conta' AND alvo_id = $1`, [comprador.id])).rows[0].id);
    expect((await pedir(mod3, comprador.id, { caso_id: casoConta, motivo: 'Denúncia contra a conta.', dado: 'email' })).json.valor).toBe(comprador.email);
    expect((await pedir(mod3, denunciante.id, { caso_id: casoConta, motivo: 'Ouvir quem denunciou.', dado: 'email' })).json.valor).toBe(denunciante.email);
    expect((await pedir(mod3, vend.id, { caso_id: casoConta, motivo: 'Conta fora deste caso.', dado: 'email' })).status).toBe(404);
    // avaliação: comprador confirma a compra, avalia o vendedor e a avaliação é denunciada
    const c = await h('POST', '/api/meus-anuncios', vend, { ...DADOS, titulo: 'Moeda para avaliacao ficticia' });
    const f1 = await foto(vend); const f2 = await foto(vend);
    const e = await h('PUT', `/api/meus-anuncios/${c.json.id}`, vend, { ...DADOS, titulo: 'Moeda para avaliacao ficticia', versao: c.json.versao, declaracao_itens_proibidos: true,
      fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
    const env = await h('POST', `/api/meus-anuncios/${c.json.id}/acoes`, vend, { acao: 'enviar', versao: e.json.versao });
    const ap = await h('POST', `/api/moderacao/anuncios/${c.json.id}/decisao`, mod2, { acao: 'aprovar', versao: env.json.versao, checklist: CHK });
    expect(ap.status, ap.texto).toBe(200);
    expect((await h('PUT', `/api/anuncios/${c.json.id}/interesse`, comprador)).status).toBe(204);
    const v = await h('POST', `/api/meus-anuncios/${c.json.id}/acoes`, vend, { acao: 'vender', versao: ap.json.versao, comprador_id: comprador.id, valor: 5000 });
    expect(v.status, v.texto).toBe(200);
    const neg = String((await a.adm.query(`SELECT id FROM balcao.negociacao WHERE anuncio_id = $1`, [c.json.id])).rows[0].id);
    expect((await h('POST', `/api/negociacoes/${neg}/confirmar`, comprador)).status).toBe(200);
    const av = await h('POST', `/api/negociacoes/${neg}/avaliacao`, comprador, { nota: 1, comentario: 'Comentario ficticio para denuncia' });
    expect(av.status, av.texto).toBe(201);
    const avId = String((await a.adm.query(`SELECT id FROM balcao.avaliacao WHERE negociacao_id = $1`, [neg])).rows[0].id);
    const da = await h('POST', '/api/denuncias', vend, { alvo_tipo: 'avaliacao', alvo_id: avId, motivo: 'abuso', texto: 'Avaliação falsa e ofensiva.' });
    expect(da.status, da.texto).toBe(202);
    const casoAv = String((await a.adm.query(`SELECT id FROM balcao.denuncia WHERE alvo_tipo = 'avaliacao' AND alvo_id = $1`, [avId])).rows[0].id);
    expect((await pedir(mod3, comprador.id, { caso_id: casoAv, motivo: 'Autor da avaliação denunciada.', dado: 'email' })).json.valor).toBe(comprador.email);
    expect((await pedir(mod3, vend.id, { caso_id: casoAv, motivo: 'Quem denunciou a avaliação.', dado: 'telefone' })).json.valor).toBe(TEL);
    expect((await pedir(mod3, estranho.id, { caso_id: casoAv, motivo: 'Conta fora deste caso.', dado: 'email' })).status).toBe(404);
  });

  it('limite diário por moderador: o 11º pedido do dia dá 429 com Retry-After', async () => {
    for (let i = 3; i < 10; i++) expect((await pedir(mod, vend.id, { caso_id: denunciaId, motivo: `Pedido de teste ${i}.`, dado: 'email' })).status).toBe(200);
    const r = await pedir(mod, vend.id, { caso_id: denunciaId, motivo: 'Pedido além do limite.', dado: 'email' });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(r.texto).not.toContain(vend.email);
  });
});

describe('admin: configuração e auditoria', () => {
  it('PATCH /admin/config/:nome: só admin com reautenticação, versão conferida, valor pela regra da tabela, chave nova recusada', async () => {
    const v0 = Number((await a.adm.query(`SELECT versao FROM balcao.config WHERE chave = 'revelacao_limite_dia'`)).rows[0].versao);
    expect((await h('PATCH', '/api/admin/config/revelacao_limite_dia', adm, { valor: 15, versao: v0 })).json.erro?.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    expect((await h('PATCH', '/api/admin/config/revelacao_limite_dia', mod, { valor: 15, versao: v0 })).status).toBe(403);
    adm = await reautenticar(adm);
    expect((await h('PATCH', '/api/admin/config/revelacao_limite_dia', adm, { valor: 5000, versao: v0 })).status).toBe(400);
    expect((await h('PATCH', '/api/admin/config/revelacao_limite_dia', adm, { valor: 'vinte', versao: v0 })).status).toBe(400);
    expect((await h('PATCH', '/api/admin/config/chave_que_nao_existe', adm, { valor: 1, versao: 1 })).status).toBe(404);
    expect((await h('PATCH', '/api/admin/config/revelacao_limite_dia', adm, { valor: 15, versao: v0 + 7 })).json.erro?.codigo).toBe('VERSAO_ALTERADA');
    const ok = await h('PATCH', '/api/admin/config/revelacao_limite_dia', adm, { valor: 15, versao: v0 });
    expect(ok.status, ok.texto).toBe(200);
    expect(ConfigAtualizada.parse(ok.json)).toEqual({ nome: 'revelacao_limite_dia', valor: 15, versao: v0 + 1 });
    expect((await a.adm.query(`SELECT valor::text AS v, alterada_por FROM balcao.config WHERE chave = 'revelacao_limite_dia'`)).rows[0]).toEqual({ v: '15', alterada_por: adm.id });
  });

  it('GET /admin/auditoria: só admin; lista a troca de configuração e os pedidos de contato, filtra por ação e nunca traz e-mail', async () => {
    expect((await h('GET', '/api/admin/auditoria', mod, undefined)).status).toBe(403);
    const r = await h('GET', '/api/admin/auditoria?limite=50', adm, undefined);
    expect(r.status, r.texto).toBe(200);
    const lista = Auditoria.parse(r.json);
    expect(lista.itens.some((i) => i.acao === 'config.alterar' && i.ator_id === adm.id && i.depois?.contagem === 15)).toBe(true);
    expect(lista.itens.some((i) => i.acao === 'anuncio.aprovar' || i.acao.startsWith('anuncio.'))).toBe(true);
    const f = Auditoria.parse((await h('GET', '/api/admin/auditoria?acao=conta.dados_contato&limite=5', adm, undefined)).json);
    expect(f.itens).toHaveLength(5);
    expect(f.itens.every((i) => i.acao === 'conta.dados_contato')).toBe(true);
    expect(f.proximo_cursor).not.toBeNull();
    const p2 = Auditoria.parse((await h('GET', `/api/admin/auditoria?acao=conta.dados_contato&limite=5&cursor=${encodeURIComponent(String(f.proximo_cursor))}`, adm, undefined)).json);
    expect(p2.itens.map((i) => i.id).some((id) => f.itens.map((x) => x.id).includes(id))).toBe(false);
    expect((await h('GET', '/api/admin/auditoria?acao=ACAO%20INVALIDA', adm, undefined)).status).toBe(400);
    for (const p of [vend, denunciante, mod, adm]) expect(r.texto).not.toContain(p.email);
  });

  it('o limite diário de pedidos de contato vem da configuração (também acima de 50) e é conferido pela contagem própria', async () => {
    const v = Number((await a.adm.query(`SELECT versao FROM balcao.config WHERE chave = 'dados_contato_limite_dia'`)).rows[0].versao);
    const feitos = Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.pedido_dado_contato WHERE moderador_id = $1`, [mod.id])).rows[0].n);
    expect(feitos).toBe(10);
    expect((await h('PATCH', '/api/admin/config/dados_contato_limite_dia', adm, { valor: 101, versao: v })).status).toBe(400);
    const up = await h('PATCH', '/api/admin/config/dados_contato_limite_dia', adm, { valor: 12, versao: v });
    expect(up.status, up.texto).toBe(200);
    const corpo = { caso_id: denunciaId, motivo: 'Pedido depois do novo limite.', dado: 'email' };
    expect((await pedir(mod, vend.id, corpo)).json.restantes_hoje).toBe(1);
    expect((await pedir(mod, vend.id, corpo)).json.restantes_hoje).toBe(0);
    expect((await pedir(mod, vend.id, corpo)).status).toBe(429);
    // 60 (acima do corte de 50 de uma página da auditoria): continua contando certo
    await a.adm.query(`UPDATE balcao.config SET valor = '60' WHERE chave = 'dados_contato_limite_dia'`);
    await a.adm.query(`INSERT INTO balcao.pedido_dado_contato (auditoria_id, moderador_id, motivo) SELECT gen_random_uuid(), $1, 'Carga de teste' FROM generate_series(1, 47)`, [mod.id]);
    expect((await pedir(mod, vend.id, corpo)).json.restantes_hoje).toBe(0);
    expect((await pedir(mod, vend.id, corpo)).status).toBe(429);
  });
});

describe('0470: pessoas cadastradas (GET /admin/contas e POST /admin/contas/:id/dado)', () => {
  let adm3: Pessoa;
  beforeAll(async () => {
    adm3 = await pessoa('Admin Pessoas');
    await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [adm3.id]);
  });
  it('lista só para o admin, sem e-mail nem telefone; busca pelo nome', async () => {
    expect((await h('GET', '/api/admin/contas', mod)).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await h('GET', '/api/admin/contas', null)).status).toBe(401);
    const r = await h('GET', `/api/admin/contas?busca=${encodeURIComponent('Vendedor Ficticio')}`, adm3);
    expect(r.status, r.texto).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const p = (r.json.itens as Array<Record<string, unknown>>).find((x) => x.id === vend.id);
    expect(p).toMatchObject({ nome: 'Vendedor Ficticio', tem_email: true, tem_telefone: true });
    expect(Number(p?.anuncios_total)).toBeGreaterThanOrEqual(1);
    expect(r.texto).not.toContain(vend.email);
    expect(r.texto).not.toContain('912345678');
    expect((await h('GET', '/api/admin/contas?estado=excluida', adm3)).status).toBe(400);
  });

  it('e-mail e telefone um por vez, com senha confirmada, motivo e registro; nada no log', async () => {
    const corpo = { dado: 'email', motivo: 'Conferir cadastro suspeito' };
    expect((await h('POST', `/api/admin/contas/${vend.id}/dado`, adm3, corpo)).json.erro?.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    adm3 = await reautenticar(adm3);
    const em = await h('POST', `/api/admin/contas/${vend.id}/dado`, adm3, corpo);
    expect(em.status, em.texto).toBe(200);
    expect(em.json).toMatchObject({ dado: 'email', valor: vend.email });
    expect(em.headers.get('cache-control')).toBe('no-store');
    const tel = await h('POST', `/api/admin/contas/${vend.id}/dado`, adm3, { dado: 'telefone', motivo: 'Investigar denúncia ou golpe' });
    expect(tel.json).toMatchObject({ dado: 'telefone', valor: TEL });
    const sem = await h('POST', `/api/admin/contas/${estranho.id}/dado`, adm3, { dado: 'telefone', motivo: 'Investigar denúncia ou golpe' });
    expect(sem.status).toBe(404);
    expect(sem.json.erro?.mensagem).toContain('não cadastrou telefone');
    const aud = (await a.adm.query(`SELECT alvo_tipo, alvo_id FROM balcao.auditoria WHERE acao = 'conta.dados_contato' AND ator_id = $1`, [adm3.id])).rows;
    expect(aud).toEqual([{ alvo_tipo: 'conta', alvo_id: vend.id }, { alvo_tipo: 'conta', alvo_id: vend.id }]);
    expect(JSON.stringify(A.log)).not.toContain(vend.email);
  });
});
