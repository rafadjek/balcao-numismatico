import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assinarChamada } from '../../../apps/agendador/src/assinatura.ts';
import type { FacebookPort } from '../../../apps/bff/src/facebook.ts';
import { ORIGEM, criarConta, entrar, http, montarAmbiente, novoIp, sha, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/**
 * M4 pela API real: referência de preços, catálogo do dia, consentimento do Facebook, painel e verificação da página (A90)
 * e a fila da página no tick com uma Graph API simulada (A95: sucesso, incerto, token vencido, página errada, post inexistente).
 */
let a: Ambiente; let F: Bff; let semFb: Bff;
const PAGINA = '1234567890';
const TOKEN = 'EAAB'.padEnd(80, 'x');
const fake = { modo: 'ok' as 'ok' | 'rede' | 'vencido' | 'outra', posts: new Map<string, string>(), retirados: [] as string[], fotos: [] as number[], n: 0 };
const fabrica = (): FacebookPort => ({
  async quemSou() {
    if (fake.modo === 'vencido') return { tipo: 'falha', codigo: 'TOKEN_EXPIRADO', degradar: true };
    return { tipo: 'ok', id: fake.modo === 'outra' ? '999999' : PAGINA, nome: fake.modo === 'outra' ? 'Perfil pessoal' : 'Balcão Numismático' };
  },
  async publicar(texto) {
    if (fake.modo === 'rede') return { tipo: 'incerto' };
    const id = `${PAGINA}_${++fake.n}`;
    fake.posts.set(id, texto);
    return { tipo: 'ok', postId: id };
  },
  // Post com fotos (0460): mesmo comportamento; guarda quantas fotos foram.
  async publicarFotos(texto, urls) {
    if (fake.modo === 'rede') return { tipo: 'incerto' };
    const id = `${PAGINA}_${++fake.n}`;
    fake.posts.set(id, texto);
    fake.fotos.push(urls.length);
    return { tipo: 'ok', postId: id };
  },
  async comentarios() { return { tipo: 'ok', itens: [] }; },
  async responderPrivado() { return { tipo: 'ok' }; },
  async responderComentario() { return { tipo: 'ok' }; },
  async retirar(id) { fake.retirados.push(id); return fake.posts.delete(id) ? { tipo: 'ok' } : { tipo: 'nao_existe' }; },
  async procurar(codigo) {
    for (const [id, t] of fake.posts) if (t.includes(`Código ${codigo}\n`)) return { tipo: 'achado', postId: id };
    return { tipo: 'nao_achado' };
  }
});

interface Pessoa { id: string; cookie: string; csrf: string; hash: string }
const pessoa = async (nome: string, bff: Bff = F): Promise<Pessoa> => {
  const c = await criarConta(a, bff, nome);
  const e = await entrar(bff, c.email, c.senha);
  const token = e.cookie.split(';')[0]!.split('=').slice(1).join('=');
  return { id: c.id, cookie: e.cookie, csrf: e.csrf, hash: sha(token) };
};
const h = (metodo: string, caminho: string, p: Pessoa | null, corpo?: unknown, bff: Bff = F): Promise<Resp> =>
  http(bff.url, metodo, caminho, { ...(p ? { cookie: p.cookie, csrf: p.csrf } : {}), ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}) });
async function tick(bff: Bff = F): Promise<Record<string, number>> {
  const corpo = JSON.stringify({ lote: 5 });
  const c = await assinarChamada({ chave: a.env.TICK_HMAC as string, metodo: 'POST', caminho: '/api/interno/tick', corpo, agora: Date.now() });
  const r = await fetch(`${bff.url}/api/interno/tick`, { method: 'POST', headers: { ...c, 'content-type': 'application/json', 'x-ip-teste': novoIp() }, body: corpo });
  expect(r.status).toBe(200);
  return ((await r.json()) as { contagens: Record<string, number> }).contagens;
}
/** O PoolBanco dos testes apaga os canais a cada cadastro: recoloca o Facebook ligado (como depois da verificação). */
async function canalFacebook(ligado = true): Promise<void> {
  await a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado, alterada_em) VALUES ('facebook', $1, 'ok', now() - interval '1 hour')
    ON CONFLICT (nome) DO UPDATE SET ligado = $1, estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL, alterada_em = now() - interval '1 hour'`, [ligado]);
}
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda 2000 Reis 1935 Republica', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', denominacao: '2000 Réis', ano: 1935, material: 'Prata', conservacao: 'SOB' } };
async function anuncioAtivo(p: Pessoa): Promise<{ id: string; numero: number }> {
  const ctx = JSON.stringify({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
  const cr = (await a.adm.query<{ r: { status: number; corpo: Record<string, unknown> } }>(`SELECT api.anuncio_criar($1, $2::jsonb, $3::jsonb) AS r`, [p.hash, ctx, JSON.stringify(DADOS)])).rows[0]!.r;
  expect(cr.status, JSON.stringify(cr.corpo)).toBe(201);
  await a.adm.query(`UPDATE balcao.anuncio SET estado = 'ativo', aprovado_em = now() WHERE id = $1`, [cr.corpo.id]);
  const numero = Number((await a.adm.query<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [cr.corpo.id])).rows[0]!.numero);
  return { id: cr.corpo.id as string, numero };
}

beforeAll(async () => {
  a = await montarAmbiente();
  F = await a.criarBff({ env: { FACEBOOK_PAGINA_ID: PAGINA, FACEBOOK_TOKEN: TOKEN }, facebook: fabrica });
  semFb = await a.criarBff({ facebook: fabrica });
}, 300_000);
afterAll(async () => { await a?.encerrar(); });

describe('M4: referência de preços e catálogo do dia', () => {
  it('referência: entrada validada; abaixo de 5 só a contagem; com 5 a faixa, sem "preço justo" (A94)', async () => {
    expect((await h('GET', '/api/referencias-preco?tipo=moeda&denominacao=2000%20reis&ano=1935&conservacao=XYZ', null)).status).toBe(400);
    expect((await h('GET', '/api/referencias-preco?tipo=moeda&denominacao=2000%20reis&ano=1935&conservacao=SOB&telefone=1', null)).status).toBe(400);
    const url = '/api/referencias-preco?tipo=moeda&denominacao=2000%20reis&ano=1935&conservacao=SOB';
    let r = await h('GET', url, null);
    expect(r.status, r.texto).toBe(200);
    expect(r.json).toEqual({ suficiente: false, n: 0, minimo: 5, estimativa: null });
    for (const v of [10000, 12000, 14000, 16000, 30000]) {
      await a.adm.query(`INSERT INTO balcao.negociacao (valor_declarado, estado, confirmada_em, dados_comparacao) VALUES ($1, 'confirmada', now() - interval '1 day', $2::jsonb)`,
        [v, JSON.stringify({ tipo: 'moeda', categoria: 'peca_avulsa', quantidade: 1, replica: false, amostra_valida: true, item: { denominacao: '2000 Réis', ano: 1935, conservacao: 'SOB' } })]);
    }
    r = await h('GET', url, null);
    expect(r.json).toMatchObject({ suficiente: true, n: 5, menor_centavos: 10000, maior_centavos: 30000 });
    expect(r.texto).not.toMatch(/justo|mercado/i);
  });

  it('catálogo: só as peças novas, com foto assinada e sem contato; nada novo = 404 (A92)', async () => {
    await a.adm.query(`UPDATE balcao.anuncio SET aprovado_em = now() - interval '2 days' WHERE estado = 'ativo'`);
    const vazio = await h('GET', '/api/catalogos/hoje', null, undefined, semFb);
    expect(vazio.status).toBe(404);
    const v = await pessoa('Vendedor Catalogo', semFb);
    const an = await anuncioAtivo(v);
    const r = await h('GET', '/api/catalogos/hoje', null);   // outro BFF: o cache de 1 min é por instância
    expect(r.status, r.texto).toBe(200);
    const itens = r.json.itens as Array<Record<string, unknown>>;
    expect(itens.map((i) => i.codigo)).toContain(`#NUM-${an.numero}`);
    expect(r.texto).not.toMatch(/email|telefone|@/i);
  });
});

describe('M4: página do Facebook', () => {
  it('consentimento do vendedor: CSRF exigido; liga e desliga', async () => {
    const p = await pessoa('Vendedor Facebook');
    let r = await h('GET', '/api/conta/facebook', p);
    expect(r.status, r.texto).toBe(200);
    expect(r.json).toMatchObject({ consentido: false, pagina_url: `https://www.facebook.com/${PAGINA}` });
    expect((await http(F.url, 'PUT', '/api/conta/facebook', { cookie: p.cookie, ip: novoIp(), corpo: { consentir: true } })).status).toBe(403);
    expect((await h('PUT', '/api/conta/facebook', p, { consentir: true })).status).toBe(400);   // sem a versão do texto
    r = await h('PUT', '/api/conta/facebook', p, { consentir: true, versao: 'fb-2026-12-06' });
    expect(r.json).toMatchObject({ consentido: true });
    r = await h('PUT', '/api/conta/facebook', p, { consentir: false });
    expect(r.json).toMatchObject({ consentido: false });
  });

  it('painel só para admin; verificar exige senha confirmada e recusa token de outra página ou perfil (A90)', async () => {
    const comum = await pessoa('Pessoa Comum');
    expect((await h('GET', '/api/admin/facebook', comum)).status).toBe(403);
    const adm = await pessoa('Admin Facebook');
    await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [adm.id]);
    await canalFacebook(false);
    await a.adm.query(`UPDATE balcao.canal SET erro_codigo = 'AGUARDANDO_CREDENCIAL' WHERE nome = 'facebook'`);
    const p = await h('GET', '/api/admin/facebook', adm);
    expect(p.status, p.texto).toBe(200);
    expect(p.json).toMatchObject({ configurado: true, ligado: false, erro_codigo: 'AGUARDANDO_CREDENCIAL' });
    expect(p.texto).not.toContain(TOKEN);
    await a.adm.query(`UPDATE balcao.sessao SET reautenticada_em = now() - interval '2 hours' WHERE conta_id = $1`, [adm.id]);
    expect((await h('POST', '/api/admin/facebook/verificar', adm, {})).json.erro).toMatchObject({ codigo: 'REAUTENTICACAO_NECESSARIA' });
    await a.adm.query(`UPDATE balcao.sessao SET reautenticada_em = now() WHERE conta_id = $1`, [adm.id]);
    fake.modo = 'outra';
    let v = await h('POST', '/api/admin/facebook/verificar', adm, {});
    expect(v.status, v.texto).toBe(200);
    expect(v.json.verificacao).toEqual({ ok: false, codigo: 'PAGINA_ERRADA', pagina_nome: null });
    expect(v.json.erro_codigo).toBe('AGUARDANDO_CREDENCIAL');   // continua sem poder ligar
    fake.modo = 'ok';
    v = await h('POST', '/api/admin/facebook/verificar', adm, {});
    expect(v.json.verificacao).toEqual({ ok: true, codigo: null, pagina_nome: 'Balcão Numismático' });
    expect(v.json.erro_codigo).toBeNull();
    expect(v.texto).not.toContain(TOKEN);
  });

  it('tick: publica só com consentimento, retira ao vender, pausa com token vencido e o site segue no ar (A87–A91, A96)', async () => {
    const sim = await pessoa('Vendedor Sim'); const nao = await pessoa('Vendedor Nao');
    await h('PUT', '/api/conta/facebook', sim, { consentir: true, versao: 'fb-2026-12-06' });
    await canalFacebook(true);
    await a.adm.query(`UPDATE balcao.anuncio SET aprovado_em = now() - interval '3 days' WHERE estado = 'ativo'`);
    const an = await anuncioAtivo(sim);
    await anuncioAtivo(nao);
    fake.posts.clear();
    // sem credencial no servidor (outro BFF): nada é publicado (A86)
    await tick(semFb);
    expect(fake.posts.size).toBe(0);
    // canal recém-ligado (como o /admin deixa): o tick confere a página e o canal fica ok
    await a.adm.query(`UPDATE balcao.canal SET estado = 'degradado', erro_codigo = 'SEM_CHECAGEM', aberto_ate = now() WHERE nome = 'facebook'`);
    const c = await tick();
    expect((await a.adm.query(`SELECT estado, erro_codigo FROM balcao.canal WHERE nome = 'facebook'`)).rows[0]).toEqual({ estado: 'ok', erro_codigo: null });
    expect(c.facebook_feitos).toBe(1);
    expect(fake.posts.size).toBe(1);
    const [postId, texto] = [...fake.posts.entries()][0]!;
    expect(texto).toContain(`Código #NUM-${an.numero}`);
    expect(texto).toContain(`${ORIGEM}/anuncio/NUM-${an.numero}`);
    expect(texto).not.toMatch(/@|telefone|whats/i);
    await tick();
    expect(fake.posts.size).toBe(1);   // não repete
    await a.adm.query(`UPDATE balcao.anuncio SET estado = 'vendido', vendido_em = now() WHERE id = $1`, [an.id]);
    await tick();
    expect(fake.retirados).toContain(postId);
    expect(fake.posts.size).toBe(0);
    // token vencido: canal degradado e pausado; o site continua respondendo
    const outro = await anuncioAtivo(sim);
    await canalFacebook(true);
    fake.modo = 'vencido';
    await tick();
    const k = (await a.adm.query(`SELECT estado, erro_codigo FROM balcao.canal WHERE nome = 'facebook'`)).rows[0];
    expect(k).toEqual({ estado: 'degradado', erro_codigo: 'TOKEN_EXPIRADO' });
    expect((await h('GET', '/api/anuncios', null)).status).toBe(200);
    expect((await h('GET', `/api/anuncios/NUM-${outro.numero}`, null)).status).toBe(200);
    // resultado incerto: procura antes de repetir (não duplica o post)
    fake.modo = 'ok';
    await a.adm.query(`UPDATE balcao.canal SET aberto_ate = now() - interval '1 second', estado = 'ok', erro_codigo = NULL WHERE nome = 'facebook'`);
    await a.adm.query(`UPDATE balcao.fb_post SET disponivel_em = now() WHERE anuncio_id = $1`, [outro.id]);
    fake.modo = 'rede';
    await tick();
    expect((await a.adm.query(`SELECT estado FROM balcao.fb_post WHERE anuncio_id = $1`, [outro.id])).rows[0]).toEqual({ estado: 'incerto' });
    fake.modo = 'ok';
    fake.posts.set(`${PAGINA}_900`, `x\nCódigo #NUM-${outro.numero}\n\nVeja`);   // tinha saído, sim
    await a.adm.query(`UPDATE balcao.fb_post SET disponivel_em = now() WHERE anuncio_id = $1`, [outro.id]);
    await tick();
    expect((await a.adm.query(`SELECT estado, post_id FROM balcao.fb_post WHERE anuncio_id = $1`, [outro.id])).rows[0]).toEqual({ estado: 'publicado', post_id: `${PAGINA}_900` });
    expect(fake.posts.size).toBe(1);
  });
});
