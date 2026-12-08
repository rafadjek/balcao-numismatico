import crypto from 'node:crypto';
import http2 from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnuncioDono, DetalheAnuncioPublico, ListaAnuncios } from '@balcao/shared/contratos';
import { criarProcessadorSimulado } from '../../../apps/bff/src/adaptadores-simulados.ts';
import { limparFotos } from '../../../apps/bff/src/rotas-anuncios.ts';
import type { ArmazenamentoPort, Banco, FuncaoRpc, RespostaRpc } from '../../../apps/bff/src/portas.ts';
import { ORIGEM, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/** L3B1b: rotas de anúncio com HTTP real, banco real, processador e Storage simulados e duas instâncias do BFF. */
let a: Ambiente; let A: Bff; let B: Bff;
interface Pessoa { id: string; cookie: string; csrf: string }
let dono: Pessoa; let outra: Pessoa;
let leituras = 0;
const contarLeituras: ArmazenamentoPort = {
  gravar: (k, b) => a.storage.porta.gravar(k, b), apagar: (k) => a.storage.porta.apagar(k),
  ler: (k) => { leituras++; return a.storage.porta.ler(k); }
};
let seq = 0;
const JPEG = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`ficticio-${++seq}-${crypto.randomUUID()}`)]);
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 200 Réis ficticia', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC' } };

const pessoa = async (bff: Bff, nome: string): Promise<Pessoa> => {
  const c = await criarConta(a, bff, nome);
  const e = await entrar(bff, c.email, c.senha);
  return { id: c.id, cookie: e.cookie, csrf: e.csrf };
};
const com = (p: Pessoa | null, extra: Record<string, unknown> = {}) => ({ ...(p ? { cookie: p.cookie, csrf: p.csrf } : {}), ip: novoIp(), ...extra });
async function subir(bff: Bff, p: Pessoa | null, corpo: Buffer | string, tipo = 'image/jpeg'): Promise<Resp> {
  const h = new Headers({ origin: ORIGEM, 'content-type': tipo, 'x-ip-teste': novoIp() });
  if (p) { h.set('cookie', p.cookie); h.set('x-csrf', p.csrf); }
  const r = await fetch(`${bff.url}/api/fotos`, { method: 'POST', headers: h, body: corpo });
  const t = await r.text();
  return { status: r.status, headers: r.headers, texto: t, json: ((): Record<string, any> => { try { return JSON.parse(t); } catch { return {}; } })() }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
async function foto(p: Pessoa, bff = A): Promise<string> {
  const r = await subir(bff, p, JPEG());
  expect(r.status, r.texto).toBe(201);
  return r.json.id as string;
}
/** Rascunho completo (2 fotos, declaração) pelas rotas. */
async function anuncio(p: Pessoa, extra: Record<string, unknown> = {}, bff = A): Promise<{ id: string; codigo: string; versao: number }> {
  const c = await http(bff.url, 'POST', '/api/meus-anuncios', { ...com(p), corpo: { ...DADOS, ...extra } });
  expect(c.status, c.texto).toBe(201);
  const f1 = await foto(p, bff); await a.adm.query(`UPDATE balcao.foto SET reservado_ate = reservado_ate WHERE false`);
  const f2 = await foto(p, bff);
  const e = await http(bff.url, 'PUT', `/api/meus-anuncios/${c.json.id}`, { ...com(p), corpo: { ...DADOS, ...extra, versao: c.json.versao, declaracao_itens_proibidos: true, fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] } });
  expect(e.status, e.texto).toBe(200);
  return { id: c.json.id, codigo: c.json.codigo, versao: e.json.versao };
}
const publicar = async (id: string): Promise<void> => { await a.adm.query(`UPDATE balcao.anuncio SET estado = 'ativo', aprovado_em = now(), versao = versao + 1 WHERE id = $1`, [id]); };
const estado = async (id: string, e: string, pausa?: string): Promise<void> => {
  await a.adm.query(`UPDATE balcao.pausa SET encerrada_em = now() WHERE anuncio_id = $1 AND encerrada_em IS NULL`, [id]);
  await a.adm.query(`UPDATE balcao.anuncio SET estado = $2, vendido_em = CASE WHEN $2 = 'vendido' THEN now() END, removido_em = CASE WHEN $2 = 'removido' THEN now() END, removido_por_tipo = CASE WHEN $2 = 'removido' THEN 'moderador' END WHERE id = $1`, [id, e]);
  if (pausa) await a.adm.query(`INSERT INTO balcao.pausa (anuncio_id, origem, motivo) VALUES ($1, $2, 'teste')`, [id, pausa]);
};
const numero = (codigo: string): string => codigo.replace('#', '');
const buscar = (bff: Bff, qs: string): Promise<Resp> => http(bff.url, 'GET', `/api/anuncios?${qs}`, { ip: novoIp() });
const codigosDe = (r: Resp): string[] => (r.json.itens as Array<{ codigo: string }>).map((x) => x.codigo);
const get = (bff: Bff, caminho: string): Promise<Resp> => http(bff.url, 'GET', caminho, { ip: novoIp() });
const SEM_CONTATO = /wa\.me|telefone|whatsapp|\+?\d{10,}|@[a-z0-9-]+\.[a-z]{2,}/i;
// Remove links assinados e UUIDs (ids internos podem ter 10+ dígitos seguidos por acaso e disparar
// o padrão de telefone sem ser contato). O padrão de telefone continua valendo para todo o resto.
const semLinks = (s: string): string =>
  s.replace(/e=\d+&(amp;)?a=[\w-]+/g, '').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>');

beforeAll(async () => {
  a = await montarAmbiente({ publicacaoAutomatica: false });
  await a.config('foto_proc_conta', 5);   // vários envios seguidos nos testes; o limite de 1 por conta é provado no banco
  A = await a.criarBff({ armazenamento: contarLeituras });
  B = await a.criarBff();
  dono = await pessoa(A, 'Vendedora Ficticia');
  outra = await pessoa(B, 'Outra Pessoa');
}, 180_000);
afterAll(async () => { await a?.encerrar(); });

describe('fluxo do vendedor, mídia e busca pública', () => {
  it('cria, envia fotos, edita, envia e lista; o link privado vale só para a mesma sessão; a mídia pública usa o cache só depois de conferir assinatura e banco', async () => {
    const c = await http(A.url, 'POST', '/api/meus-anuncios', { ...com(dono), corpo: DADOS });
    expect(c.status).toBe(201);
    expect(AnuncioDono.safeParse(c.json).success).toBe(true);
    expect(c.json).toMatchObject({ estado: 'rascunho', codigo: expect.stringMatching(/^#NUM-\d+$/), titulo: DADOS.titulo });
    const f1 = await subir(A, dono, JPEG());
    expect(f1.status).toBe(201);
    expect(f1.json.url_privada).toMatch(/^\/midia\/[0-9a-f-]{36}\/1600\?e=\d+&a=[\w-]+&k=d$/);
    const priv = await fetch(`${A.url}${f1.json.url_privada}`, { headers: { cookie: dono.cookie } });
    expect([priv.status, priv.headers.get('content-type'), priv.headers.get('cache-control')]).toEqual([200, 'image/webp', 'private, no-store']);
    await priv.arrayBuffer();
    expect((await fetch(`${A.url}${f1.json.url_privada}`)).status).toBe(403);                         // sem sessão
    expect((await fetch(`${B.url}${f1.json.url_privada}`, { headers: { cookie: outra.cookie } })).status).toBe(403); // outra sessão (A15)
    const f2 = await foto(dono);
    const e = await http(B.url, 'PUT', `/api/meus-anuncios/${c.json.id}`, { ...com(dono), corpo: { ...DADOS, versao: c.json.versao, declaracao_itens_proibidos: true, fotos: [{ id: f1.json.id, papel: 'anverso', ordem: 0, alt: 'a' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'b' }] } });
    expect(e.status, e.texto).toBe(200);
    const env = await http(A.url, 'POST', `/api/meus-anuncios/${c.json.id}/acoes`, { ...com(dono), corpo: { acao: 'enviar', versao: e.json.versao } });
    expect(env.json).toMatchObject({ id: c.json.id, estado: 'pendente' });
    const lista = await http(A.url, 'GET', '/api/meus-anuncios?estado=pendente', com(dono));
    expect(lista.status).toBe(200);
    expect(lista.json.itens.map((x: { id: string }) => x.id)).toContain(c.json.id);
    expect(codigosDe(await buscar(A, 'q=200'))).not.toContain(c.json.codigo);                          // pendente não aparece
    expect((await get(A, `/api/anuncios/${numero(c.json.codigo)}`)).status).toBe(404);
    await publicar(c.json.id);
    const l = await buscar(A, `q=${encodeURIComponent('reis')}`);
    expect(l.status).toBe(200);
    expect(ListaAnuncios.safeParse(l.json).success).toBe(true);
    expect(codigosDe(l)).toContain(c.json.codigo);
    const d = await get(B, `/api/anuncios/${numero(c.json.codigo)}`);
    expect(DetalheAnuncioPublico.safeParse(d.json).success).toBe(true);
    expect(d.json).toMatchObject({ id: c.json.id, estado: 'ativo', faixa: null });
    expect(SEM_CONTATO.test(semLinks(d.texto + l.texto))).toBe(false);
    const url = d.json.fotos[0].url as string;
    const antes = leituras;
    const m1 = await fetch(`${A.url}${url}`);
    expect([m1.status, m1.headers.get('content-type')]).toEqual([200, 'image/webp']);
    expect(Number(/^public, max-age=(\d+)$/.exec(m1.headers.get('cache-control') ?? '')?.[1])).toBeLessThanOrEqual(600);
    expect(Number(/max-age=(\d+)/.exec(m1.headers.get('cache-control') ?? '')?.[1])).toBeGreaterThan(0);
    await m1.arrayBuffer();
    expect(leituras).toBe(antes + 1);
    await (await fetch(`${A.url}${url}`)).arrayBuffer();
    expect(leituras).toBe(antes + 1);                                                                   // 2ª vez: veio do cache
    expect((await fetch(`${A.url}${url.replace(/a=[\w-]+/, 'a=' + 'A'.repeat(43))}`)).status).toBe(403); // assinatura ruim: nem banco nem cache
    expect((await fetch(`${A.url}${url.replace('k=p', 'k=d')}`)).status).toBe(403);
    expect((await fetch(`${A.url}${url.replace('/1600', '/480')}`)).status).toBe(403);                  // tamanho trocado muda a assinatura
    await estado(c.json.id, 'removido');                                                                // retirado: link válido e cópia no cache, mas 404 já
    expect((await fetch(`${A.url}${url}`)).status).toBe(404);
    expect(leituras).toBe(antes + 1);
    expect((await get(A, `/api/midia/urls?ids=${f1.json.id}`)).json).toEqual({ urls: [] });
  });

  it('renovação de links: GET /midia/urls devolve links só do que a pessoa pode ver (público para todos; rascunho só para o dono)', async () => {
    const x = await anuncio(dono, { titulo: 'Anuncio para renovar links' });
    const f = (await http(A.url, 'GET', `/api/meus-anuncios/${x.id}`, com(dono))).json.fotos[0].id as string;
    expect((await get(A, `/api/midia/urls?ids=${f}`)).json.urls).toEqual([]);
    const meu = await http(A.url, 'GET', `/api/midia/urls?ids=${f}`, com(dono));
    expect(meu.json.urls).toHaveLength(1);
    expect(meu.json.urls[0].url).toMatch(/k=d$/);
    await publicar(x.id);
    const pub = await get(B, `/api/midia/urls?ids=${f}`);
    expect(pub.json.urls[0].url).toMatch(/k=p$/);
    expect((await fetch(`${B.url}${pub.json.urls[0].url}`)).status).toBe(200);
    expect((await get(A, `/api/midia/urls?ids=${Array(25).fill(f).join(',')}`)).status).toBe(400);
  });

  it('vendedor, UF, preço e #NUM via HTTP; parâmetros ruins e telefone na consulta dão 400; texto malicioso na busca não vira SQL', async () => {
    const x = await anuncio(dono, { titulo: 'Cedula antiga de mil cruzeiros', tipo: 'cedula', preco_centavos: 8000, campos_dominio: { pais: 'Brasil', denominacao: '1000 Cruzeiros', ano: 1990 } });
    await publicar(x.id);
    expect(codigosDe(await buscar(A, `vendedor=${dono.id}&tipo=cedula&uf=SP&preco_max=9000`))).toEqual([x.codigo]);
    expect(codigosDe(await buscar(A, `vendedor=${dono.id}&uf=RJ`))).toEqual([]);
    expect(codigosDe(await buscar(A, `q=${encodeURIComponent('#' + numero(x.codigo))}`))).toEqual([x.codigo]);
    expect((await buscar(A, `vendedor=${dono.id}&limite=1`)).json.itens).toHaveLength(1);
    for (const ruim of ['uf=XX', 'preco_min=9&preco_max=1', 'limite=99', 'tipo=carro', 'q=', 'cursor=lixo', 'vendedor=1', 'x=1', 'telefone=5511999999999', 'tipo=moeda&tipo=cedula']) {
      expect((await buscar(A, ruim)).status, ruim).toBe(400);
    }
    expect((await buscar(A, `q=${encodeURIComponent("'; DROP TABLE balcao.anuncio; --")}`)).status).toBe(200);
  });

  it('limite de buscas por IP: o excedente recebe 429 com Retry-After e tentar_em', async () => {
    const lim = await a.criarBff({ buscaPorMinuto: 5 });
    const ip = novoIp();
    const rs: Resp[] = [];
    for (let i = 0; i < 7; i++) rs.push(await http(lim.url, 'GET', '/api/anuncios', { ip }));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect(Number(rs[5]?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(rs[5]?.json.erro.tentar_em).toBeTruthy();
    expect((await http(lim.url, 'GET', '/api/anuncios', { ip: novoIp() })).status).toBe(200);
  });
});

describe('visibilidade: matriz estado x pausa x conta em lista, detalhe, HTML e mídia', () => {
  it('só ativo sem pausa (e vendido sem pausa bloqueadora, fora da lista) aparece; o resto dá 404 real em todas as saídas', async () => {
    const v = await anuncio(dono, { titulo: 'Anuncio da matriz de visibilidade' });
    await publicar(v.id);
    const urlFoto = (await get(A, `/api/anuncios/${numero(v.codigo)}`)).json.fotos[0].url as string;
    const casos: Array<[string, string | undefined, boolean, boolean]> = [   // estado, pausa, naLista, noDetalheHtmlMidia
      ['ativo', undefined, true, true], ['ativo', 'dono', false, false], ['ativo', 'denuncia', false, false], ['pausado', 'dono', false, false],
      ['pendente', undefined, false, false], ['recusado', undefined, false, false], ['rascunho', undefined, false, false], ['removido', undefined, false, false],
      ['vendido', undefined, false, true], ['vendido', 'dono', false, true], ['vendido', 'inatividade', false, true],
      ['vendido', 'denuncia', false, false], ['vendido', 'moderador', false, false], ['vendido', 'suspensao', false, false], ['vendido', 'exclusao', false, false]
    ];
    for (const [e, pausa, lista, resto] of casos) {
      await estado(v.id, e, pausa);
      const rot = `${e}+${pausa ?? 'sem pausa'}`;
      expect(codigosDe(await buscar(A, `q=${encodeURIComponent('matriz visibilidade')}`)).includes(v.codigo), `lista ${rot}`).toBe(lista);
      const det = await get(B, `/api/anuncios/${numero(v.codigo)}`);
      expect(det.status, `detalhe ${rot}`).toBe(resto ? 200 : 404);
      if (resto && e === 'vendido') expect(det.json.faixa).toBe('vendida');
      const html = await get(A, `/anuncio/${numero(v.codigo)}`);
      expect(html.status, `html ${rot}`).toBe(resto ? 200 : 404);
      if (!resto) {
        expect(html.texto).not.toContain('matriz de visibilidade');
        expect(html.texto, `og ${rot}`).not.toMatch(/og:(title|description|image|url)|rel="canonical"/);   // L8: metadados de compartilhamento também somem
        expect(html.texto).toContain('noindex');
      }
      expect((await fetch(`${B.url}${urlFoto}`)).status, `midia ${rot}`).toBe(resto ? 200 : 404);
      // og:image de endereço fixo: segue a página (vendido sem pausa bloqueadora ainda mostra a foto; o resto, 404)
      const og = await fetch(`${A.url}/anuncio/${numero(v.codigo)}/foto`);
      expect(og.status, `og foto ${rot}`).toBe(resto ? 200 : 404);
      if (resto) {
        expect(og.headers.get('content-type')).toBe('image/webp');
        expect(html.texto).toContain(`/anuncio/${numero(v.codigo)}/foto"`);
      }
    }
    await estado(v.id, 'ativo');
    // L8: toda conta que não está ativa esconde o anúncio em todas as saídas (antes só 'suspensa' era conferida)
    for (const ec of ['suspensa', 'banida', 'carencia', 'excluindo', 'excluida']) {
      await a.adm.query(`UPDATE balcao.conta SET estado = $2 WHERE id = $1`, [dono.id, ec]);
      expect(codigosDe(await buscar(A, `q=${encodeURIComponent('matriz visibilidade')}`)), `lista conta ${ec}`).not.toContain(v.codigo);
      expect((await get(A, `/api/anuncios/${numero(v.codigo)}`)).status, `detalhe conta ${ec}`).toBe(404);
      const hx = await get(A, `/anuncio/${numero(v.codigo)}`);
      expect(hx.status, `html conta ${ec}`).toBe(404);
      expect(hx.texto).not.toMatch(/og:title|matriz de visibilidade/);
      expect((await fetch(`${A.url}${urlFoto}`)).status, `midia conta ${ec}`).toBe(404);
      expect((await fetch(`${A.url}/anuncio/${numero(v.codigo)}/foto`)).status, `og foto conta ${ec}`).toBe(404);
      expect((await get(A, `/api/perfis/${dono.id}`)).status, `perfil conta ${ec}`).toBe(404);
    }
    await a.adm.query(`UPDATE balcao.conta SET estado = 'ativa' WHERE id = $1`, [dono.id]);
    expect((await get(A, `/api/anuncios/${numero(v.codigo)}`)).status).toBe(200);
  });

  it('A05: não existe /sitemap.xml (nenhum anúncio listado para buscadores)', async () => {
    const r = await get(A, '/sitemap.xml');
    expect(r.status).toBe(404);
    expect(r.texto).not.toMatch(/NUM-\d/);
    expect((await get(A, '/api/sitemap.xml')).status).toBe(404);
  });

  it('404 uniforme: inexistente, malformado e oculto têm a mesma resposta; o HTML 404 não traz dado do anúncio', async () => {
    const o = await anuncio(dono, { titulo: 'Oculto segredo uniforme' });
    const rs = [numero(o.codigo), 'NUM-999999999', 'NUM-12', 'lixo', 'NUM-1001%27'];
    const resp = await Promise.all(rs.map((r) => get(A, `/api/anuncios/${r}`)));
    expect(new Set(resp.map((r) => JSON.stringify({ s: r.status, e: r.json.erro }))).size).toBe(1);
    expect(resp[0]?.status).toBe(404);
    const htmls = await Promise.all(rs.map((r) => get(A, `/anuncio/${r}`)));
    expect(new Set(htmls.map((h) => h.texto)).size).toBe(1);
    expect(htmls[0]?.status).toBe(404);
    expect(htmls[0]?.texto).toContain('noindex');
    expect(htmls[0]?.texto).not.toContain('segredo');
  });
});

describe('A14 e A05: texto malicioso escapado e nenhum contato', () => {
  it('título e descrição com <script> e aspas voltam escapados no HTML e nos metadados; o JSON entrega o texto como dado', async () => {
    const t = `<script>alert(1)</script> "><img src=x onerror=alert(2)>`;
    const x = await anuncio(dono, { titulo: t, descricao: `Descricao com <b>tag</b> e ' aspas "duplas" & ecomercial` });
    await publicar(x.id);
    const h = await get(A, `/anuncio/${numero(x.codigo)}`);
    expect(h.status).toBe(200);
    expect(h.headers.get('content-type')).toMatch(/text\/html/);
    expect(h.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(h.texto).not.toContain('<script>alert');
    expect(h.texto).not.toMatch(/<img src=x/);
    expect(h.texto).not.toContain('"><img');
    expect(h.texto).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(h.texto).toContain('&quot;&gt;&lt;img');
    expect(h.texto).toContain('&lt;b&gt;tag&lt;/b&gt;');
    expect(SEM_CONTATO.test(semLinks(h.texto))).toBe(false);
    expect((await get(A, `/api/anuncios/${numero(x.codigo)}`)).json.titulo).toBe(t);
    // negativo: o detector do teste enxerga HTML sem escape
    const ruim = `<meta property="og:title" content="${t}">`;
    expect(ruim.includes('<script>alert') && /"><img/.test(ruim)).toBe(true);
  });

  it('varredura: nenhuma resposta pública traz telefone, e-mail ou wa.me; nenhuma rota de anúncio aceita telefone', async () => {
    const x = await anuncio(dono, { titulo: 'Varredura sem contato' });
    await publicar(x.id);
    const rs = [await buscar(A, 'limite=24'), await get(A, `/api/anuncios/${numero(x.codigo)}`), await get(A, `/anuncio/${numero(x.codigo)}`)];
    for (const r of rs) expect(SEM_CONTATO.test(semLinks(r.texto)), r.texto.slice(0, 80)).toBe(false);
    for (const corpo of [{ ...DADOS, telefone: '+5511999999999' }, { ...DADOS, titulo: 'Fale no (11) 99999-9999 agora' }, { ...DADOS, descricao: 'Chame em wa.me/5511999999999 sem demora' }]) {
      expect((await http(A.url, 'POST', '/api/meus-anuncios', { ...com(dono), corpo })).status, JSON.stringify(corpo).slice(0, 60)).toBe(400);
    }
  });
});

describe('A15: ids alheios (escrita e leitura de rascunho) dão 404 e deixam registro', () => {
  it('GET, PUT, PATCH preço, ações, DELETE de foto, foto alheia no PUT e mídia privada', async () => {
    const meu = await anuncio(dono, { titulo: 'Rascunho do vendedor A15' });
    const atual = (await http(A.url, 'GET', `/api/meus-anuncios/${meu.id}`, com(dono))).json;
    const fotoDono = atual.fotos[0].id as string;
    const antes = Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE resultado = 'negado'`))[0]!.n);
    const rs: Resp[] = [
      await http(B.url, 'GET', `/api/meus-anuncios/${meu.id}`, com(outra)),
      await http(B.url, 'PUT', `/api/meus-anuncios/${meu.id}`, { ...com(outra), corpo: { ...DADOS, versao: meu.versao, declaracao_itens_proibidos: true, fotos: [] } }),
      await http(B.url, 'PATCH', `/api/meus-anuncios/${meu.id}/preco`, { ...com(outra), corpo: { preco_centavos: 10000, versao: meu.versao } }),
      await http(B.url, 'POST', `/api/meus-anuncios/${meu.id}/acoes`, { ...com(outra), corpo: { acao: 'enviar', versao: meu.versao } }),
      await http(B.url, 'POST', `/api/meus-anuncios/${meu.id}/acoes`, { ...com(outra), corpo: { acao: 'descartar', versao: meu.versao } }),
      await http(B.url, 'DELETE', `/api/fotos/${fotoDono}`, com(outra))
    ];
    for (const r of rs) expect([r.status, r.json.erro?.codigo]).toEqual([404, 'NAO_ENCONTRADO']);
    const meuB = await http(B.url, 'POST', '/api/meus-anuncios', { ...com(outra), corpo: DADOS });
    const alheia = await http(B.url, 'PUT', `/api/meus-anuncios/${meuB.json.id}`, { ...com(outra), corpo: { ...DADOS, versao: meuB.json.versao, declaracao_itens_proibidos: true, fotos: [{ id: fotoDono, papel: 'anverso', ordem: 0, alt: 'x' }] } });
    expect(alheia.status).toBe(404);
    expect((await fetch(`${B.url}${atual.fotos[0].url_privada}`, { headers: { cookie: outra.cookie } })).status).toBe(403);
    expect((await http(B.url, 'GET', `/api/midia/urls?ids=${fotoDono}`, com(outra))).json).toEqual({ urls: [] });
    const depois = Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE resultado = 'negado'`))[0]!.n);
    expect(depois - antes).toBeGreaterThanOrEqual(rs.length + 2);
    const cont = await http(A.url, 'GET', `/api/meus-anuncios/${meu.id}`, com(dono));
    expect([cont.json.estado, cont.json.versao, cont.json.fotos.length]).toEqual(['rascunho', meu.versao, 2]);   // nada mudou
    expect((await http(A.url, 'GET', `/api/meus-anuncios/${meu.id}`, { ip: novoIp() })).status).toBe(401);
    expect((await http(A.url, 'PATCH', `/api/meus-anuncios/${meu.id}/preco`, { cookie: dono.cookie, ip: novoIp(), corpo: { preco_centavos: 10000, versao: meu.versao } })).json.erro.codigo).toBe('CSRF_INVALIDO');
    expect((await http(A.url, 'GET', '/api/meus-anuncios/nao-e-uuid', com(dono))).status).toBe(400);
  });
});

describe('upload simulado (A13, lado do BFF)', () => {
  it('411 sem Content-Length, 413 acima de 8 MiB, 415 por tipo, 422 para HTML, EXE disfarçado ou WebP, 401 sem sessão e 403 sem CSRF; PNG válido passa e recusas não seguram vaga', async () => {
    const p = await pessoa(A, 'Conta Upload');
    const u = new URL(A.url);
    const semCL = await new Promise<number>((ok, falha) => {
      const rq = http2.request({ host: u.hostname, port: u.port, method: 'POST', path: '/api/fotos', headers: { origin: ORIGEM, 'content-type': 'image/jpeg', cookie: p.cookie, 'x-csrf': p.csrf, 'x-ip-teste': novoIp(), 'transfer-encoding': 'chunked' } }, (r) => { r.resume(); ok(r.statusCode ?? 0); });
      rq.on('error', falha); rq.write(JPEG()); rq.end();
    });
    expect(semCL).toBe(411);
    const grande = await subir(A, p, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(8 * 1024 * 1024)]));
    expect([grande.status, grande.json.erro?.codigo]).toEqual([413, 'CORPO_GRANDE']);
    expect((await subir(A, p, JPEG(), 'text/html')).status).toBe(415);
    expect((await subir(A, p, JPEG(), 'image/svg+xml')).status).toBe(415);
    const html = await subir(A, p, '<html><script>alert(1)</script></html>', 'image/jpeg');
    expect([html.status, html.json.erro?.codigo]).toEqual([422, 'IMAGEM_INVALIDA']);
    expect((await subir(A, p, Buffer.from('MZ\x90\x00 programa'), 'image/png')).status).toBe(422);
    expect((await subir(A, null, JPEG())).status).toBe(401);
    const semCsrf = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: { origin: ORIGEM, 'content-type': 'image/jpeg', cookie: p.cookie, 'x-ip-teste': novoIp() }, body: JPEG() });
    expect(semCsrf.status).toBe(403);
    const png = await subir(A, p, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(crypto.randomUUID())]), 'image/png');
    expect([png.status, Object.keys(png.json).sort()]).toEqual([201, ['altura', 'id', 'largura', 'url_privada']]);
    const webp = await subir(A, p, Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.from(crypto.randomUUID())]), 'image/webp');
    expect([webp.status, webp.json.erro?.codigo]).toEqual([422, 'IMAGEM_INVALIDA']); // só JPEG e PNG (prova R1)
    // 3 recusas seguidas não travam o envio (0200: a recusa libera a vaga na hora)
    expect((await subir(A, p, JPEG())).status).toBe(201);
    // o arquivo gravado é o recodificado (nome aleatório), nunca o original
    expect(a.storage.objetos().filter((o) => o.startsWith(png.json.id))).toEqual([`${png.json.id}/1600.webp`, `${png.json.id}/480.webp`]);
  });

  it('corpo em fluxo (plano B de D1): conexão cortada antes do Content-Length libera a reserva e não grava arquivo', async () => {
    const p = await pessoa(A, 'Conta Corte');
    const u = new URL(A.url);
    const antes = a.storage.objetos().length;
    let reservou = false;
    await new Promise<void>((ok) => {
      const rq = http2.request({
        host: u.hostname, port: u.port, method: 'POST', path: '/api/fotos',
        headers: { origin: ORIGEM, 'content-type': 'image/jpeg', cookie: p.cookie, 'x-csrf': p.csrf, 'x-ip-teste': novoIp(), 'content-length': '200000' }
      });
      rq.on('error', () => ok());
      rq.on('close', () => ok());
      rq.write(Buffer.concat([JPEG(), Buffer.alloc(50_000, 1)]));
      // só corta depois de ver a reserva criada (senão o teste passaria sem testar nada)
      void (async () => {
        for (let i = 0; i < 50 && !reservou; i++) {
          await new Promise((r) => setTimeout(r, 50));
          reservou = Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1`, [p.id]))[0]?.n) > 0;
        }
        rq.destroy();
      })();
    });
    // a rota termina depois que a conexão cai: espera a reserva sair
    let n = -1;
    for (let i = 0; i < 40 && n !== 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      n = Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1`, [p.id]))[0]?.n);
    }
    expect(reservou).toBe(true);
    expect(n).toBe(0);
    expect(a.storage.objetos().length).toBe(antes);
  });

  it('processador fora do ar: 503 e a reserva é liberada; falha do Storage também libera e não deixa arquivo', async () => {
    const fora = await a.criarBff({ processador: criarProcessadorSimulado('http://127.0.0.1:1', { timeoutMs: 500 }) });
    const p = await pessoa(fora, 'Conta Processador');
    const r = await subir(fora, p, JPEG());
    expect([r.status, r.json.erro.codigo]).toEqual([503, 'PROCESSADOR_INDISPONIVEL']);
    expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1`, [p.id]))[0]?.n)).toBe(0);
    const falhaStorage: ArmazenamentoPort = { gravar: async (k, b) => (k.endsWith('480.webp') ? false : a.storage.porta.gravar(k, b)), ler: (k) => a.storage.porta.ler(k), apagar: (k) => a.storage.porta.apagar(k) };
    const ruim = await a.criarBff({ armazenamento: falhaStorage, processador: criarProcessadorSimulado(a.processador.url, { armazenamento: falhaStorage }) });
    const objetosAntes = a.storage.objetos().length;
    const r2 = await subir(ruim, p, JPEG());
    expect([r2.status, r2.json.erro.codigo]).toEqual([503, 'PROCESSADOR_INDISPONIVEL']);
    expect(a.storage.objetos().length).toBe(objetosAntes);
    expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1`, [p.id]))[0]?.n)).toBe(0);
    expect((await subir(A, p, JPEG())).status).toBe(201);
  });

  it('DELETE /fotos/:id: some do Storage e do banco; em uso dá 409; repetir dá 404; a limpeza apaga órfã vencida e mantém a linha se o Storage falhar', async () => {
    const p = await pessoa(A, 'Conta Foto Apagar');
    const id = await foto(p);
    expect(a.storage.objetos()).toEqual(expect.arrayContaining([`${id}/1600.webp`, `${id}/480.webp`]));
    expect((await http(A.url, 'DELETE', `/api/fotos/${id}`, com(p))).status).toBe(204);
    expect(a.storage.objetos().some((o) => o.startsWith(id))).toBe(false);
    expect(await a.q(`SELECT 1 FROM balcao.foto WHERE id = $1`, [id])).toHaveLength(0);
    expect((await http(A.url, 'DELETE', `/api/fotos/${id}`, com(p))).status).toBe(404);
    const x = await anuncio(p, { titulo: 'Anuncio com fotos em uso' });
    const em = (await http(A.url, 'GET', `/api/meus-anuncios/${x.id}`, com(p))).json.fotos[0].id as string;
    const uso = await http(A.url, 'DELETE', `/api/fotos/${em}`, com(p));
    expect([uso.status, uso.json.erro.codigo]).toEqual([409, 'FOTO_EM_USO']);
    expect(a.storage.objetos()).toContain(`${em}/1600.webp`);
    const orfa = await foto(p);
    await a.adm.query(`UPDATE balcao.foto SET criada_em = now() - interval '25 hours' WHERE id = $1`, [orfa]);
    const naoApaga: ArmazenamentoPort = { ...a.storage.porta, apagar: async () => false };
    expect(await limparFotos(a.bancoNovo(), naoApaga, () => undefined)).toBe(0);
    expect(await a.q(`SELECT 1 FROM balcao.foto WHERE id = $1`, [orfa])).toHaveLength(1);
    expect(await limparFotos(a.bancoNovo(), a.storage.porta, () => undefined)).toBeGreaterThanOrEqual(1);
    expect(a.storage.objetos().some((o) => o.startsWith(orfa))).toBe(false);
    expect(await a.q(`SELECT 1 FROM balcao.foto WHERE id = $1`, [orfa])).toHaveLength(0);
    expect(a.storage.objetos()).toContain(`${em}/1600.webp`);
  });
});

describe('A20 pelas rotas (contrato v8)', () => {
  it('a mesma foto enviada de novo para outro anúncio aberto dá 409 FOTO_REPETIDA com o código do outro em campos.fotos', async () => {
    const v = await pessoa(A, 'Vendedor Repetido');   // conta própria: não gasta a cota diária de fotos de `dono`
    const mesma = JPEG();
    const subirMesma = async (): Promise<string> => { const r = await subir(A, v, mesma); expect(r.status, r.texto).toBe(201); return r.json.id as string; };
    const primeiro = await http(A.url, 'POST', '/api/meus-anuncios', { ...com(v), corpo: DADOS });
    const f1 = await subirMesma(); const f2 = await foto(v);
    const fotos = (a: string, b: string) => [{ id: a, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: b, papel: 'reverso', ordem: 1, alt: 'reverso' }];
    const e1 = await http(A.url, 'PUT', `/api/meus-anuncios/${primeiro.json.id}`, { ...com(v), corpo: { ...DADOS, versao: primeiro.json.versao, declaracao_itens_proibidos: true, fotos: fotos(f1, f2) } });
    expect(e1.status, e1.texto).toBe(200);
    const segundo = await http(A.url, 'POST', '/api/meus-anuncios', { ...com(v), corpo: DADOS });
    const g1 = await subirMesma(); const g2 = await foto(v);
    const e2 = await http(A.url, 'PUT', `/api/meus-anuncios/${segundo.json.id}`, { ...com(v), corpo: { ...DADOS, versao: segundo.json.versao, declaracao_itens_proibidos: true, fotos: fotos(g1, g2) } });
    expect(e2.status, e2.texto).toBe(409);
    expect(e2.json.erro.codigo).toBe('FOTO_REPETIDA');
    expect(e2.json.erro.campos.fotos).toContain(primeiro.json.codigo);
    expect(e2.json.erro.mensagem).toContain(primeiro.json.codigo);
  });
});

describe('A19, A21 e idempotência pelas rotas', () => {
  it('criações em 24 h: a excedente recebe 429 com tentar_em; ativos+pendentes: 409 LIMITE_ANUNCIOS (valores configuráveis)', async () => {
    const p = await pessoa(A, 'Conta Limites');
    await a.config('anuncio_criacoes_max', 3);
    const rs: Resp[] = [];
    for (let i = 0; i < 4; i++) rs.push(await http(A.url, 'POST', '/api/meus-anuncios', { ...com(p), corpo: DADOS }));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 429]);
    expect(rs[3]?.json.erro.tentar_em).toBeTruthy();
    expect(Number(rs[3]?.headers.get('retry-after'))).toBeGreaterThan(0);
    await a.config('anuncio_criacoes_max', 10);
    await a.config('anuncio_limite_ativos', 1);
    const q = await pessoa(A, 'Conta Limite Ativos');
    const x = await anuncio(q, { titulo: 'Primeiro dentro do limite' }); const y = await anuncio(q, { titulo: 'Segundo fora do limite' });
    expect((await http(A.url, 'POST', `/api/meus-anuncios/${x.id}/acoes`, { ...com(q), corpo: { acao: 'enviar', versao: x.versao } })).json.estado).toBe('pendente');
    const lim = await http(A.url, 'POST', `/api/meus-anuncios/${y.id}/acoes`, { ...com(q), corpo: { acao: 'enviar', versao: y.versao } });
    expect([lim.status, lim.json.erro.codigo]).toEqual([409, 'LIMITE_ANUNCIOS']);
    await a.config('anuncio_limite_ativos', 30);
  });

  it('ações: vender, vendido some da lista e mantém o detalhe, desfazer, venda bloqueada por pausa de denúncia, descartar; repetir a mesma versão não repete o efeito', async () => {
    const p = await pessoa(A, 'Conta Acoes');
    const x = await anuncio(p, { titulo: 'Anuncio das acoes de venda' });
    await publicar(x.id);
    const v = (await http(A.url, 'GET', `/api/meus-anuncios/${x.id}`, com(p))).json.versao as number;
    const ven = await http(A.url, 'POST', `/api/meus-anuncios/${x.id}/acoes`, { ...com(p), corpo: { acao: 'vender', versao: v } });
    expect(ven.json).toMatchObject({ estado: 'vendido', versao: v + 1 });
    const rep = await http(B.url, 'POST', `/api/meus-anuncios/${x.id}/acoes`, { ...com(p), corpo: { acao: 'vender', versao: v } });
    expect([rep.status, rep.json.erro.codigo]).toEqual([409, 'VERSAO_ALTERADA']);
    expect(codigosDe(await buscar(A, 'q=acoes+venda'))).toEqual([]);
    const det = await get(A, `/api/anuncios/${numero(x.codigo)}`);
    expect([det.status, det.json.faixa]).toEqual([200, 'vendida']);
    const des = await http(A.url, 'POST', `/api/meus-anuncios/${x.id}/acoes`, { ...com(p), corpo: { acao: 'desfazer', versao: v + 1 } });
    expect(des.json.estado).toBe('ativo');
    await a.adm.query(`INSERT INTO balcao.pausa (anuncio_id, origem, motivo) VALUES ($1, 'denuncia', 'x')`, [x.id]);
    const bloq = await http(A.url, 'POST', `/api/meus-anuncios/${x.id}/acoes`, { ...com(p), corpo: { acao: 'vender', versao: v + 2 } });
    expect(bloq.status).toBe(409);
    expect((await a.q<{ estado: string }>(`SELECT estado FROM balcao.anuncio WHERE id = $1`, [x.id]))[0]?.estado).toBe('ativo');
    const d = await anuncio(p, { titulo: 'Rascunho para descartar' });
    const desc = await http(A.url, 'POST', `/api/meus-anuncios/${d.id}/acoes`, { ...com(p), corpo: { acao: 'descartar', versao: d.versao } });
    expect(desc.json.estado).toBe('removido');
    expect(await a.q(`SELECT 1 FROM balcao.anuncio WHERE id = $1`, [d.id])).toHaveLength(0);
    expect((await http(A.url, 'POST', `/api/meus-anuncios/${x.id}/acoes`, { ...com(p), corpo: { acao: 'vender', versao: v, comprador_id: 'x' } })).status).toBe(400);
  });

  it('Idempotency-Key: mesma chave e corpo em duas instâncias ao mesmo tempo cria um anúncio só; outro corpo 409; chave inválida 400; sem chave cria outro; chave é por conta', async () => {
    const p = await pessoa(A, 'Conta Idempotente');
    const k = crypto.randomUUID();
    const rs = await Promise.all([A, B, A, B].map((b) => http(b.url, 'POST', '/api/meus-anuncios', { ...com(p), cab: { 'idempotency-key': k }, corpo: DADOS })));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(rs.map((r) => r.json.id)).size).toBe(1);
    expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.anuncio WHERE dono_id = $1`, [p.id]))[0]?.n)).toBe(1);
    const outro = await http(B.url, 'POST', '/api/meus-anuncios', { ...com(p), cab: { 'idempotency-key': k }, corpo: { ...DADOS, titulo: 'Outro titulo qualquer' } });
    expect([outro.status, outro.json.erro.codigo]).toEqual([409, 'IDEMPOTENCIA_CONFLITO']);
    expect((await http(A.url, 'POST', '/api/meus-anuncios', { ...com(p), cab: { 'idempotency-key': 'abc' }, corpo: DADOS })).status).toBe(400);
    expect((await http(A.url, 'POST', '/api/meus-anuncios', { ...com(p), corpo: DADOS })).json.id).not.toBe(rs[0]?.json.id);
    expect((await http(B.url, 'POST', '/api/meus-anuncios', { ...com(outra), cab: { 'idempotency-key': k }, corpo: DADOS })).json.id).not.toBe(rs[0]?.json.id);
  });
});

describe('trava de 95% do espaço (A46)', () => {
  it('banco ou fotos em 95% recusam foto nova com 507 COTA_ARMAZENAMENTO sem reservar nada; sem medida ou abaixo de 95% segue normal', async () => {
    const v = await pessoa(A, 'Vendedor Espaco');
    const antes = await a.adm.query(`SELECT recurso, usado, reservado, teto, medido_em, fonte FROM balcao.cota WHERE recurso IN ('banco','arquivos')`);
    const fotosDe = async (): Promise<number> => Number((await a.adm.query(`SELECT count(*)::int AS n FROM balcao.foto WHERE dono_id = $1`, [v.id])).rows[0].n);
    try {
      for (const recurso of ['banco', 'arquivos']) {
        await a.adm.query(`UPDATE balcao.cota SET usado = 0, reservado = 0, teto = 100, medido_em = now(), fonte = 'teste' WHERE recurso IN ('banco','arquivos')`);
        await a.adm.query(`UPDATE balcao.cota SET usado = 96 WHERE recurso = $1`, [recurso]);
        const n = await fotosDe();
        const r = await subir(A, v, JPEG());
        expect(r.status, r.texto).toBe(507);
        expect(r.json.erro?.codigo).toBe('COTA_ARMAZENAMENTO');
        expect(await fotosDe()).toBe(n);
      }
      await a.adm.query(`UPDATE balcao.cota SET usado = 94 WHERE recurso IN ('banco','arquivos')`);
      expect((await subir(A, v, JPEG())).status).toBe(201);
    } finally {
      for (const c of antes.rows) await a.adm.query(`UPDATE balcao.cota SET usado = $2, reservado = $3, teto = $4, medido_em = $5, fonte = $6 WHERE recurso = $1`, [c.recurso, c.usado, c.reservado, c.teto, c.medido_em, c.fonte]);
    }
  });
});

describe('negativos: os testes pegam erros', () => {
  it('um BFF que pulasse a conferência do banco serviria foto de anúncio retirado (o BFF real não); link vencido dá 403', async () => {
    const x = await anuncio(dono, { titulo: 'Negativo mutante de midia' });
    await publicar(x.id);
    const url = (await get(A, `/api/anuncios/${numero(x.codigo)}`)).json.fotos[0].url as string;
    await estado(x.id, 'removido');
    const real = a.bancoNovo();
    const mutante: Banco = { chamar: async (fn: FuncaoRpc, h, ctx, dados): Promise<RespostaRpc> =>
      fn === 'midia_conferir' ? { status: 200, corpo: { itens: (dados.ids as string[]).map((id) => ({ id, publica: true, dono: false })) } } : real.chamar(fn, h, ctx, dados) };
    const M = await a.criarBff({ banco: mutante });
    expect((await fetch(`${M.url}${url}`)).status).toBe(200);
    expect((await fetch(`${A.url}${url}`)).status).toBe(404);
    const futuro = await a.criarBff({ agora: () => Date.now() + 11 * 60_000 });
    expect((await fetch(`${futuro.url}${url}`)).status).toBe(403);
  });
});
