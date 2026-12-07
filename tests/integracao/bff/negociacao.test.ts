import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ListaAnuncios, ListaNegociacoes, PerfilPublico } from '@balcao/shared/contratos';
import { ORIGEM, SENHA, cookieDe, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/** L5B2: rotas da negociação com HTTP real, banco real e duas instâncias do BFF. */
let a: Ambiente; let A: Bff; let B: Bff;
interface Pessoa { id: string; email: string; cookie: string; csrf: string }
const capturadas: Resp[] = [];
let seq = 0;
const TEL = '+5511987654321';
const TEL_DIGITOS = '5511987654321';
const JPEG = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`ficticio-${++seq}-${crypto.randomUUID()}`)]);
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 200 Réis ficticia', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC' } };
const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };

const pessoa = async (bff: Bff, nome = 'Pessoa Ficticia'): Promise<Pessoa> => {
  const c = await criarConta(a, bff, nome);
  const e = await entrar(bff, c.email, c.senha);
  return { id: c.id, email: c.email, cookie: e.cookie, csrf: e.csrf };
};
async function h(bff: Bff, metodo: string, caminho: string, p: Pessoa | null, corpo?: unknown, cab?: Record<string, string>, guardar = true): Promise<Resp> {
  const r = await http(bff.url, metodo, caminho, { ...(p ? { cookie: p.cookie, csrf: p.csrf } : {}), ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}), ...(cab ? { cab } : {}) });
  if (guardar) capturadas.push(r);
  return r;
}
async function foto(p: Pessoa): Promise<string> {
  const hd = new Headers({ origin: ORIGEM, 'content-type': 'image/jpeg', 'x-ip-teste': novoIp(), cookie: p.cookie, 'x-csrf': p.csrf });
  const r = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: hd, body: JPEG() });
  const j = JSON.parse(await r.text()) as { id: string };
  expect(r.status).toBe(201);
  return j.id;
}
async function pendente(p: Pessoa): Promise<{ id: string; versao: number }> {
  const c = await h(A, 'POST', '/api/meus-anuncios', p, DADOS);
  expect(c.status, c.texto).toBe(201);
  const f1 = await foto(p); const f2 = await foto(p);
  const e = await h(A, 'PUT', `/api/meus-anuncios/${c.json.id}`, p, { ...DADOS, versao: c.json.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, e.texto).toBe(200);
  const x = await h(A, 'POST', `/api/meus-anuncios/${c.json.id}/acoes`, p, { acao: 'enviar', versao: e.json.versao });
  expect(x.status, x.texto).toBe(200);
  return { id: c.json.id, versao: x.json.versao };
}
async function ativo(p: Pessoa): Promise<{ id: string; versao: number }> {
  const an = await pendente(p);
  const r = await h(A, 'POST', `/api/moderacao/anuncios/${an.id}/decisao`, mod, { acao: 'aprovar', versao: an.versao, checklist: CHK });
  expect(r.status, r.texto).toBe(200);
  return { id: an.id, versao: r.json.versao };
}
const numDe = async (id: string): Promise<string> => `NUM-${String((await a.adm.query(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [id])).rows[0].numero)}`;
const cont = async (sql: string, p: unknown[] = []): Promise<number> => Number((await a.adm.query(sql, p)).rows[0].n);
/** Respostas que, por definição, trazem dado da própria pessoa (e-mail na sessão) ou o telefone revelado: fora da varredura. */
const SEM_VARREDURA = (r: Resp): boolean => r.json.telefone !== undefined;

let vend: Pessoa; let semc: Pessoa; let comp1: Pessoa; let comp2: Pessoa; let comp3: Pessoa; let mod: Pessoa; let rev: Pessoa;
let anuncio: { id: string; versao: number }; let anuncioSemContato: { id: string; versao: number };
let varreduraAntes = ''; let logsAntes = '';

beforeAll(async () => {
  a = await montarAmbiente({ publicacaoAutomatica: false });
  await a.config('foto_proc_conta', 20);
  A = await a.criarBff(); B = await a.criarBff();
  vend = await pessoa(A, 'Vendedora Ficticia'); semc = await pessoa(B, 'Sem Contato Ficticio'); comp1 = await pessoa(A, 'Comprador Um'); comp2 = await pessoa(B, 'Comprador Dois');
  comp3 = await pessoa(A, 'Comprador Tres'); mod = await pessoa(A, 'Moderador Um'); rev = await pessoa(B, 'Revelador Ficticio');
  await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [mod.id]);
  // o vendedor cadastra o telefone (reautenticação exigida); o cookie gira
  const re = await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: vend.cookie, csrf: vend.csrf, corpo: { senha: SENHA } });
  expect(re.status).toBe(200);
  vend.cookie = cookieDe(re) as string; vend.csrf = re.json.csrf as string;
  const ct = await http(A.url, 'PUT', '/api/conta/contato', { cookie: vend.cookie, csrf: vend.csrf, corpo: { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' } });
  expect(ct.status, ct.texto).toBe(200);
  anuncio = await ativo(vend);
  anuncioSemContato = await ativo(semc);
  // fotografia do que já passou: nada de telefone antes da revelação (varredura abaixo)
  await h(B, 'GET', `/api/anuncios/${await numDe(anuncio.id)}`, null);
  await http(B.url, 'GET', `/anuncio/${await numDe(anuncio.id)}`, { ip: novoIp() }).then((r) => capturadas.push(r));
  varreduraAntes = capturadas.filter((r) => !SEM_VARREDURA(r)).map((r) => r.texto).join('\n');
  logsAntes = JSON.stringify([A.log, B.log]);
}, 300_000);
afterAll(async () => { await a?.encerrar(); });

const SEM_TEL = (t: string): void => {
  expect(t).not.toContain(TEL_DIGITOS); expect(t).not.toContain(TEL); expect(t).not.toContain('987654321'); expect(t).not.toMatch(/wa\.me/i);
};

describe('privacidade: nada de telefone antes da revelação', () => {
  it('respostas, HTML e logs de tudo o que ocorreu até aqui não têm telefone nem wa.me (varredura)', () => {
    expect(varreduraAntes.length).toBeGreaterThan(1000);
    SEM_TEL(varreduraAntes);
    SEM_TEL(logsAntes);
  });
  it('o detalhe público e o perfil do vendedor não trazem telefone, e-mail nem sinal de contato', async () => {
    const d = await h(B, 'GET', `/api/anuncios/${await numDe(anuncio.id)}`, null);
    expect(d.status).toBe(200);
    SEM_TEL(d.texto); expect(d.texto).not.toContain(vend.email);
    const p = await h(B, 'GET', `/api/perfis/${vend.id}`, null);
    expect(p.status, p.texto).toBe(200);
    PerfilPublico.parse(p.json);
    SEM_TEL(p.texto); expect(p.texto).not.toContain(vend.email);
    expect(p.json).toMatchObject({ id: vend.id, negociacoes_confirmadas: 0, avaliacoes: { quantidade: 0, nota_media: null } });
  });
});

describe('contato do anúncio', () => {
  it('sem sessão 401; sem CSRF 403; sem Origin 403; corpo com telefone 400; id inválido 400; anúncio inexistente 404', async () => {
    const u = `/api/anuncios/${anuncio.id}/contato`;
    expect((await h(B, 'POST', u, null)).status).toBe(401);
    expect((await http(B.url, 'POST', u, { cookie: rev.cookie, ip: novoIp() })).json.erro?.codigo).toBe('CSRF_INVALIDO');
    expect((await http(B.url, 'POST', u, { cookie: rev.cookie, csrf: rev.csrf, origem: null, ip: novoIp() })).status).toBe(403);
    expect((await http(B.url, 'POST', u, { cookie: rev.cookie, csrf: rev.csrf, origem: 'https://evil.example', ip: novoIp() })).status).toBe(403);
    expect((await h(B, 'POST', u, rev, { telefone: '+5511999999999' })).status).toBe(400);
    expect((await h(B, 'POST', '/api/anuncios/nao-e-uuid/contato', rev)).status).toBe(400);
    expect((await h(B, 'POST', `/api/anuncios/${crypto.randomUUID()}/contato`, rev)).status).toBe(404);
    expect(await cont(`SELECT count(*) AS n FROM balcao.revelacao_contato WHERE conta_id = $1`, [rev.id])).toBe(0);
  });
  it('corpo `{}` (o que a tela manda) vale como vazio em favorito, interesse e contato; `{}` com campo continua 400', async () => {
    const p = await pessoa(B, 'Corpo Vazio Ficticio');
    expect((await h(B, 'PUT', `/api/favoritos/${anuncio.id}`, p, {})).status).toBe(204);
    expect((await h(B, 'PUT', `/api/anuncios/${anuncio.id}/interesse`, p, {})).status).toBe(204);
    const r = await h(B, 'POST', `/api/anuncios/${anuncio.id}/contato`, p, {}, undefined, false);
    expect(r.status, r.texto).toBe(200);
    expect(r.json.tipo).toBe('telefone');
    expect((await h(B, 'POST', `/api/anuncios/${anuncio.id}/contato`, p, { email: 'x@exemplo.invalid' })).status).toBe(400);
    expect((await h(B, 'PUT', `/api/favoritos/${anuncio.id}`, p, [])).status).toBe(400);
    // desfaz, para não mudar as contagens dos testes seguintes
    expect((await h(B, 'DELETE', `/api/anuncios/${anuncio.id}/interesse`, p)).status).toBe(204);
    expect((await h(B, 'DELETE', `/api/favoritos/${anuncio.id}`, p)).status).toBe(204);
  });
  it('caso próprio: o dono não revela o próprio contato (403 CASO_PROPRIO)', async () => {
    const r = await h(A, 'POST', `/api/anuncios/${anuncio.id}/contato`, vend);
    expect(r.status).toBe(403);
    expect(r.json.erro.codigo).toBe('CASO_PROPRIO');
    SEM_TEL(r.texto);
  });
  it('vendedor sem contato: 409 SEM_CONTATO, sem telefone', async () => {
    const r = await h(A, 'POST', `/api/anuncios/${anuncioSemContato.id}/contato`, comp1);
    expect(r.status).toBe(409);
    expect(r.json.erro.codigo).toBe('SEM_CONTATO');
    SEM_TEL(r.texto);
  });
  it('C1: vendedor com e-mail de contato: a revelação devolve o e-mail (sem link), no-store e registrada; o e-mail não aparece antes nem nos logs', async () => {
    const ve = await pessoa(A, 'Vendedor Email Ficticio');
    const re = await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: ve.cookie, csrf: ve.csrf, corpo: { senha: SENHA } });
    ve.cookie = cookieDe(re) as string; ve.csrf = re.json.csrf as string;
    const EM = 'contato.vendedor@exemplo.com.br';
    expect((await http(A.url, 'PUT', '/api/conta/contato', { cookie: ve.cookie, csrf: ve.csrf, corpo: { tipo: 'email', email: EM, consentimento_versao: '2026-12-05' } })).status).toBe(200);
    const an = await ativo(ve);
    const det = await h(B, 'GET', `/api/anuncios/${await numDe(an.id)}`, null);
    expect(det.texto).not.toContain('contato.vendedor');
    const r = await h(B, 'POST', `/api/anuncios/${an.id}/contato`, comp2);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ tipo: 'email', email: EM });
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(await cont(`SELECT count(*) AS n FROM balcao.revelacao_contato WHERE conta_id = $1 AND anuncio_id = $2 AND resultado = 'permitida'`, [comp2.id, an.id])).toBe(1);
    expect(JSON.stringify([A.log, B.log])).not.toContain('contato.vendedor');
  });
  it('25 revelações simultâneas (2 instâncias): 20 liberadas com no-store e 5 com 429 e Retry-After; só 20 permitidas no banco; telefone só nas liberadas e fora dos logs', async () => {
    const rs = await Promise.all(Array.from({ length: 25 }, (_, i) => h(i % 2 ? A : B, 'POST', `/api/anuncios/${anuncio.id}/contato`, rev, undefined, undefined, false)));
    const okk = rs.filter((r) => r.status === 200); const lim = rs.filter((r) => r.status === 429);
    expect(okk).toHaveLength(20);
    expect(lim).toHaveLength(5);
    for (const r of okk) {
      expect(r.json).toEqual({ tipo: 'telefone', telefone: TEL, link_externo: `https://wa.me/${TEL_DIGITOS}` });
      expect(r.headers.get('cache-control')).toContain('no-store');
    }
    for (const r of lim) {
      expect(r.json.erro.codigo).toBe('LIMITE_ATINGIDO');
      expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
      SEM_TEL(r.texto);
    }
    expect(await cont(`SELECT count(*) AS n FROM balcao.revelacao_contato WHERE conta_id = $1 AND resultado = 'permitida'`, [rev.id])).toBe(20);
    expect(await cont(`SELECT count(*) AS n FROM balcao.revelacao_contato WHERE conta_id = $1 AND resultado = 'negada_limite'`, [rev.id])).toBe(5);
    SEM_TEL(JSON.stringify([A.log, B.log]));   // o número nunca vai para o log
    // o banco guarda só o cifrado
    const cifra = (await a.adm.query(`SELECT cifra FROM balcao.contato WHERE conta_id = $1`, [vend.id])).rows[0].cifra as Buffer;
    expect(cifra.includes(Buffer.from('987654321'))).toBe(false);
  });
  it('depois do limite, o 21º continua 429 e outra pessoa não é afetada', async () => {
    expect((await h(A, 'POST', `/api/anuncios/${anuncio.id}/contato`, rev)).status).toBe(429);
    const r = await h(A, 'POST', `/api/anuncios/${anuncio.id}/contato`, comp3);
    expect(r.status, r.texto).toBe(200);
    expect(r.json.telefone).toBe(TEL);
  });
});

describe('bloqueio nos dois sentidos', () => {
  it('não bloqueia a si mesmo (403), conta inexistente 404, id inválido 400; CSRF e sessão exigidos', async () => {
    expect((await h(A, 'PUT', `/api/bloqueios/${comp1.id}`, comp1)).json.erro.codigo).toBe('CASO_PROPRIO');
    expect((await h(A, 'PUT', `/api/bloqueios/${crypto.randomUUID()}`, comp1)).status).toBe(404);
    expect((await h(A, 'PUT', '/api/bloqueios/x', comp1)).status).toBe(400);
    expect((await h(A, 'PUT', `/api/bloqueios/${vend.id}`, null)).status).toBe(401);
    expect((await http(A.url, 'PUT', `/api/bloqueios/${vend.id}`, { cookie: comp1.cookie, ip: novoIp() })).json.erro?.codigo).toBe('CSRF_INVALIDO');
    expect((await http(A.url, 'DELETE', `/api/bloqueios/${vend.id}`, { cookie: comp1.cookie, csrf: comp1.csrf, origem: null, ip: novoIp() })).status).toBe(403);
  });
  it('quem bloqueia o vendedor não revela, não demonstra interesse e não favorita; a lista mostra só quem EU bloqueei (nome, sem e-mail)', async () => {
    expect((await h(A, 'PUT', `/api/bloqueios/${vend.id}`, comp1)).status).toBe(204);
    expect((await h(A, 'PUT', `/api/bloqueios/${vend.id}`, comp1)).status).toBe(204);   // repetir é inofensivo
    const rv = await h(A, 'POST', `/api/anuncios/${anuncio.id}/contato`, comp1);
    expect(rv.status).toBe(403); expect(rv.json.erro.codigo).toBe('BLOQUEADO');
    expect((await h(A, 'PUT', `/api/anuncios/${anuncio.id}/interesse`, comp1)).json.erro.codigo).toBe('BLOQUEADO');
    expect((await h(A, 'PUT', `/api/favoritos/${anuncio.id}`, comp1)).status).toBe(404);
    const l = await h(A, 'GET', '/api/bloqueios', comp1);
    expect(l.status).toBe(200);
    expect(l.json.itens).toHaveLength(1);
    expect(l.json.itens[0]).toMatchObject({ conta_id: vend.id, nome: 'Vendedora Ficticia' });
    expect(Object.keys(l.json.itens[0]).sort()).toEqual(['conta_id', 'desde', 'nome']);
    expect(l.texto).not.toContain(vend.email);
    // quem foi bloqueado não vê quem o bloqueou
    expect((await h(A, 'GET', '/api/bloqueios', vend)).json.itens).toEqual([]);
  });
  it('quem é bloqueado pelo vendedor também não revela nem demonstra interesse (outro sentido)', async () => {
    expect((await h(A, 'PUT', `/api/bloqueios/${comp2.id}`, vend)).status).toBe(204);
    const rv = await h(B, 'POST', `/api/anuncios/${anuncio.id}/contato`, comp2);
    expect(rv.status).toBe(403); expect(rv.json.erro.codigo).toBe('BLOQUEADO');
    expect((await h(B, 'PUT', `/api/anuncios/${anuncio.id}/interesse`, comp2)).json.erro.codigo).toBe('BLOQUEADO');
    expect((await h(B, 'GET', '/api/bloqueios', comp2)).json.itens).toEqual([]);
    expect(await cont(`SELECT count(*) AS n FROM balcao.revelacao_contato WHERE conta_id = $1 AND resultado = 'negada_bloqueio'`, [comp2.id])).toBe(1);
  });
  it('desbloquear devolve o acesso; DELETE sem bloqueio é inofensivo', async () => {
    expect((await h(A, 'DELETE', `/api/bloqueios/${vend.id}`, comp1)).status).toBe(204);
    expect((await h(A, 'DELETE', `/api/bloqueios/${vend.id}`, comp1)).status).toBe(204);
    expect((await h(A, 'GET', '/api/bloqueios', comp1)).json.itens).toEqual([]);
    expect((await h(B, 'DELETE', `/api/bloqueios/${comp2.id}`, vend)).status).toBe(204);
    expect((await h(B, 'POST', `/api/anuncios/${anuncio.id}/contato`, comp2)).status).toBe(200);
  });
});

describe('interesse, interessados e favoritos', () => {
  it('interesse é único por anúncio (repetir não duplica); o vendedor vê só id e nome; outros não veem a lista (404)', async () => {
    expect((await h(A, 'PUT', `/api/anuncios/${anuncio.id}/interesse`, comp1)).status).toBe(204);
    expect((await h(A, 'PUT', `/api/anuncios/${anuncio.id}/interesse`, comp1)).status).toBe(204);
    expect((await h(B, 'PUT', `/api/anuncios/${anuncio.id}/interesse`, comp2)).status).toBe(204);
    expect(await cont(`SELECT count(*) AS n FROM balcao.interesse WHERE anuncio_id = $1 AND conta_id = $2`, [anuncio.id, comp1.id])).toBe(1);
    const l = await h(A, 'GET', `/api/meus-anuncios/${anuncio.id}/interessados`, vend);
    expect(l.status).toBe(200);
    expect(l.json.itens).toHaveLength(2);
    for (const i of l.json.itens) expect(Object.keys(i).sort()).toEqual(['conta_id', 'desde', 'nome']);
    expect(l.json.itens.map((i: { nome: string }) => i.nome).sort()).toEqual(['Comprador Dois', 'Comprador Um']);
    for (const e of [comp1.email, comp2.email]) expect(l.texto).not.toContain(e);
    SEM_TEL(l.texto);
    expect((await h(A, 'GET', `/api/meus-anuncios/${anuncio.id}/interessados`, comp1)).status).toBe(404);
    expect((await h(A, 'GET', `/api/meus-anuncios/${anuncio.id}/interessados`, null)).status).toBe(401);
    expect((await h(A, 'GET', `/api/meus-anuncios/${crypto.randomUUID()}/interessados`, vend)).status).toBe(404);
    expect((await h(A, 'PUT', `/api/anuncios/${crypto.randomUUID()}/interesse`, comp1)).status).toBe(404);
    expect((await h(A, 'PUT', `/api/anuncios/${anuncio.id}/interesse`, vend)).json.erro.codigo).toBe('CASO_PROPRIO');
    expect((await h(A, 'DELETE', `/api/anuncios/${anuncio.id}/interesse`, comp2)).status).toBe(204);   // só apaga o dele
    expect((await h(A, 'GET', `/api/meus-anuncios/${anuncio.id}/interessados`, vend)).json.itens).toHaveLength(1);
  });
  it('favoritos são privados e sem contador: lista no formato de cartão; remover; alheios não aparecem; inexistente 404', async () => {
    expect((await h(A, 'PUT', `/api/favoritos/${anuncio.id}`, comp1)).status).toBe(204);
    expect((await h(A, 'PUT', `/api/favoritos/${anuncio.id}`, comp1)).status).toBe(204);
    expect(await cont(`SELECT count(*) AS n FROM balcao.favorito WHERE conta_id = $1`, [comp1.id])).toBe(1);
    const l = await h(A, 'GET', '/api/favoritos', comp1);
    expect(l.status, l.texto).toBe(200);
    const lista = ListaAnuncios.parse(l.json);
    expect(lista.itens).toHaveLength(1);
    expect(lista.itens[0]).toMatchObject({ codigo: `#${await numDe(anuncio.id)}`, preco_formatado: 'R$ 150,00', vendedor: { id: vend.id, nome: 'Vendedora Ficticia' } });
    expect(lista.itens[0]?.foto?.url).toMatch(/^\/midia\//);
    expect(l.texto).not.toMatch(/favoritos?_?(total|contador|count)|"total"/i);
    expect((await h(A, 'GET', '/api/favoritos', comp3)).json.itens).toEqual([]);
    expect((await h(A, 'GET', '/api/favoritos?limite=0', comp1)).status).toBe(400);
    expect((await h(A, 'GET', '/api/favoritos?cursor=abc', comp1)).status).toBe(400);
    expect((await h(A, 'PUT', `/api/favoritos/${crypto.randomUUID()}`, comp1)).status).toBe(404);
    expect((await h(A, 'PUT', `/api/favoritos/${anuncio.id}`, null)).status).toBe(401);
    expect((await http(A.url, 'PUT', `/api/favoritos/${anuncio.id}`, { cookie: comp1.cookie, ip: novoIp() })).json.erro?.codigo).toBe('CSRF_INVALIDO');
    expect((await h(A, 'DELETE', `/api/favoritos/${anuncio.id}`, comp3)).status).toBe(204);   // o de outra pessoa não some
    expect((await h(A, 'GET', '/api/favoritos', comp1)).json.itens).toHaveLength(1);
    expect((await h(A, 'DELETE', `/api/favoritos/${anuncio.id}`, comp1)).status).toBe(204);
    expect((await h(A, 'GET', '/api/favoritos', comp1)).json.itens).toEqual([]);
  });
});

describe('negociação: vender com comprador, confirmar, avaliar', () => {
  let neg: string; let an2: { id: string; versao: number };
  it('avaliar sem confirmação 403; confirmar por quem não é o comprador 404; negociação inexistente 404; nada de CSRF = 403', async () => {
    an2 = await ativo(vend);
    // o comprador precisa estar entre os interessados do anúncio: quem não demonstrou interesse não vira comprador
    const semInteresse = await h(A, 'POST', `/api/meus-anuncios/${an2.id}/acoes`, vend, { acao: 'vender', versao: an2.versao, comprador_id: comp3.id, valor: 12000 });
    expect(semInteresse.status).toBe(400);
    expect((await h(A, 'PUT', `/api/anuncios/${an2.id}/interesse`, comp1)).status).toBe(204);
    const v = await h(A, 'POST', `/api/meus-anuncios/${an2.id}/acoes`, vend, { acao: 'vender', versao: an2.versao, comprador_id: comp1.id, valor: 12000 });
    expect(v.status, v.texto).toBe(200);
    neg = (await a.adm.query(`SELECT id FROM balcao.negociacao WHERE anuncio_id = $1`, [an2.id])).rows[0].id as string;
    const nota = { nota: 5, comentario: 'Tudo certo, peça conforme o anúncio' };
    const sem = await h(A, 'POST', `/api/negociacoes/${neg}/avaliacao`, comp1, nota);
    expect(sem.status).toBe(403); expect(sem.json.erro.codigo).toBe('AVALIACAO_NAO_PERMITIDA');
    expect((await h(A, 'POST', `/api/negociacoes/${neg}/avaliacao`, vend, nota)).json.erro.codigo).toBe('AVALIACAO_NAO_PERMITIDA');
    expect((await h(A, 'POST', `/api/negociacoes/${neg}/avaliacao`, comp3, nota)).json.erro.codigo).toBe('AVALIACAO_NAO_PERMITIDA');
    expect((await h(A, 'POST', `/api/negociacoes/${neg}/confirmar`, comp3)).status).toBe(404);   // id alheio
    expect((await h(A, 'POST', `/api/negociacoes/${neg}/confirmar`, vend)).status).toBe(404);     // vendedor não confirma pelo comprador
    expect((await h(A, 'POST', `/api/negociacoes/${crypto.randomUUID()}/confirmar`, comp1)).status).toBe(404);
    expect((await h(A, 'POST', `/api/negociacoes/${neg}/confirmar`, null)).status).toBe(401);
    expect((await http(A.url, 'POST', `/api/negociacoes/${neg}/confirmar`, { cookie: comp1.cookie, ip: novoIp() })).json.erro?.codigo).toBe('CSRF_INVALIDO');
    expect((await http(A.url, 'POST', `/api/negociacoes/${neg}/avaliacao`, { cookie: comp1.cookie, csrf: comp1.csrf, origem: null, corpo: nota, ip: novoIp() })).status).toBe(403);
    expect((await h(A, 'POST', `/api/negociacoes/x/confirmar`, comp1)).status).toBe(400);
    expect(await cont(`SELECT count(*) AS n FROM balcao.avaliacao WHERE negociacao_id = $1`, [neg])).toBe(0);
  });
  it('listas das duas partes mostram o papel, a outra parte (só nome) e o estado aguardando', async () => {
    const lc = await h(A, 'GET', '/api/negociacoes', comp1);
    expect(lc.status, lc.texto).toBe(200);
    const c = ListaNegociacoes.parse(lc.json);
    expect(c.itens).toHaveLength(1);
    expect(c.itens[0]).toMatchObject({ id: neg, papel: 'comprador', estado: 'aguardando_confirmacao', valor_centavos: 12000, confirmada_em: null, avaliada: false, outra_parte: { id: vend.id, nome: 'Vendedora Ficticia' } });
    expect(c.itens[0]?.anuncio.codigo).toBe(`#${await numDe(an2.id)}`);
    const lv = ListaNegociacoes.parse((await h(A, 'GET', '/api/negociacoes', vend)).json);
    expect(lv.itens[0]).toMatchObject({ papel: 'vendedor', outra_parte: { id: comp1.id, nome: 'Comprador Um' } });
    expect(JSON.stringify([lc.json, lv])).not.toContain(comp1.email);
    expect((await h(A, 'GET', '/api/negociacoes', comp3)).json.itens).toEqual([]);
  });
  it('comprador confirma; confirmar de novo 409; avalia (201); avaliar de novo 409; nota fora da faixa e campos extras 400', async () => {
    const c = await h(A, 'POST', `/api/negociacoes/${neg}/confirmar`, comp1);
    expect(c.status, c.texto).toBe(200);
    expect(c.json).toMatchObject({ id: neg, estado: 'confirmada', avaliada: false });
    expect(c.json.confirmada_em).toMatch(/^\d{4}-/);
    expect((await h(B, 'POST', `/api/negociacoes/${neg}/confirmar`, comp1)).status).toBe(409);
    for (const corpo of [{ nota: 6 }, { nota: 0 }, { nota: 3.5 }, { nota: 5, extra: 1 }, {}, { nota: 5, comentario: '' }]) {
      expect((await h(A, 'POST', `/api/negociacoes/${neg}/avaliacao`, comp1, corpo)).status, JSON.stringify(corpo)).toBe(400);
    }
    const av = await h(B, 'POST', `/api/negociacoes/${neg}/avaliacao`, comp1, { nota: 5, comentario: 'Tudo certo, peça conforme o anúncio' });
    expect(av.status, av.texto).toBe(201);
    expect(av.json).toMatchObject({ nota: 5, comentario: 'Tudo certo, peça conforme o anúncio' });
    expect((await h(A, 'POST', `/api/negociacoes/${neg}/avaliacao`, comp1, { nota: 1 })).json.erro.codigo).toBe('CONFLITO');
    expect(await cont(`SELECT count(*) AS n FROM balcao.avaliacao WHERE negociacao_id = $1`, [neg])).toBe(1);
    const l = ListaNegociacoes.parse((await h(A, 'GET', '/api/negociacoes', comp1)).json);
    expect(l.itens[0]).toMatchObject({ estado: 'confirmada', avaliada: true });
    expect((await h(A, 'GET', '/api/negociacoes?limite=1', vend)).json.proximo_cursor).toBeNull();
  });
  it('perfil real: 1 negociação confirmada, 1 avaliação, nota média escondida (menos de 3)', async () => {
    const p = await h(B, 'GET', `/api/perfis/${vend.id}`, null);
    expect(p.status, p.texto).toBe(200);
    expect(PerfilPublico.parse(p.json)).toMatchObject({ negociacoes_confirmadas: 1, avaliacoes: { quantidade: 1, nota_media: null }, rotulo_reputacao: '1 negociação confirmada' });
    expect((await h(B, 'GET', `/api/perfis/${crypto.randomUUID()}`, null)).status).toBe(404);
    expect((await h(B, 'GET', '/api/perfis/x', null)).status).toBe(400);
    expect((await h(B, 'GET', `/api/perfis/${vend.id}?x=1`, null)).status).toBe(400);
  });
  it('o vendedor não avalia o comprador e a avaliação não aparece para terceiros em nenhuma lista com e-mail', async () => {
    expect((await h(A, 'POST', `/api/negociacoes/${neg}/avaliacao`, vend, { nota: 4 })).json.erro.codigo).toBe('AVALIACAO_NAO_PERMITIDA');
    const todos = [await h(A, 'GET', '/api/negociacoes', vend), await h(A, 'GET', '/api/bloqueios', vend), await h(A, 'GET', `/api/meus-anuncios/${an2.id}/interessados`, vend)];
    for (const r of todos) for (const e of [comp1.email, comp2.email, comp3.email, rev.email]) expect(r.texto).not.toContain(e);
  });
  it('varredura final: nenhuma resposta fora das revelações trouxe telefone ou wa.me; logs sem telefone', () => {
    const t = capturadas.filter((r) => !SEM_VARREDURA(r)).map((r) => r.texto).join('\n');
    SEM_TEL(t);
    SEM_TEL(JSON.stringify([A.log, B.log]));
  });
});
