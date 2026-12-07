import crypto from 'node:crypto';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROTAS_M1, type Rota } from '@balcao/shared/contratos';
import { iniciarBff, type Servidor } from '../../../apps/bff/src/node/servidor.ts';
import { ORIGEM, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/**
 * L8 (A09, A15, A40): varredura de TODAS as 78 rotas do contrato M1 contra o BFF real (HTTP, banco local).
 * Cada rota vem da lista congelada do contrato, então rota nova entra na varredura sem editar este arquivo.
 */
let a: Ambiente; let A: Bff; let demo: Servidor;
interface Pessoa { id: string; email: string; cookie: string; csrf: string }
let dono: Pessoa; let outro: Pessoa; let comprador: Pessoa; let mod: Pessoa;
const todas: Resp[] = [];
let seq = 0;
const JPEG = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`varredura-${++seq}-${crypto.randomUUID()}`)]);
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 500 Réis ficticia', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 9000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'Império', denominacao: '500 Réis', ano: 1860, material: 'Prata', conservacao: 'MBC' } };
const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };

const pessoa = async (nome: string): Promise<Pessoa> => {
  const c = await criarConta(a, A, nome);
  const e = await entrar(A, c.email, c.senha);
  return { id: c.id, email: c.email, cookie: e.cookie, csrf: e.csrf };
};
async function h(metodo: string, caminho: string, p: Pessoa | null, corpo?: unknown, o: { origem?: string | null; semCsrf?: boolean } = {}): Promise<Resp> {
  const r = await http(A.url, metodo, caminho, {
    ...(p ? { cookie: p.cookie, ...(o.semCsrf ? {} : { csrf: p.csrf }) } : {}),
    ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}), ...(o.origem !== undefined ? { origem: o.origem } : {})
  });
  todas.push(r);
  return r;
}
/** Chamada de uma rota do contrato; POST /fotos leva bytes de imagem (o resto, JSON). */
async function chamar(r: Rota, quem: Pessoa | null, o: { origem?: string | null; semCsrf?: boolean } = {}): Promise<Resp> {
  if (r.id !== 'POST /fotos') return h(r.metodo, caminho(r), quem, corpoDe(r), o);
  const hd = new Headers({ 'content-type': 'image/jpeg', 'x-ip-teste': novoIp() });
  if (o.origem !== null) hd.set('origin', o.origem ?? ORIGEM);
  if (quem) { hd.set('cookie', quem.cookie); if (!o.semCsrf) hd.set('x-csrf', quem.csrf); }
  const f = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: hd, body: JPEG() });
  const texto = await f.text();
  const x: Resp = { status: f.status, headers: f.headers, texto, json: ((): Record<string, any> => { try { return JSON.parse(texto) as Record<string, any>; } catch { return {}; } })() }; // eslint-disable-line @typescript-eslint/no-explicit-any
  todas.push(x);
  return x;
}
async function foto(p: Pessoa): Promise<string> {
  const r = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: { origin: ORIGEM, 'content-type': 'image/jpeg', 'x-ip-teste': novoIp(), cookie: p.cookie, 'x-csrf': p.csrf }, body: JPEG() });
  const t = await r.text();
  expect(r.status, t).toBe(201);
  return (JSON.parse(t) as { id: string }).id;
}
async function rascunhoComFotos(p: Pessoa): Promise<{ id: string; versao: number; fotos: string[] }> {
  const c = await h('POST', '/api/meus-anuncios', p, DADOS);
  expect(c.status, c.texto).toBe(201);
  const fotos = [await foto(p), await foto(p)];
  const e = await h('PUT', `/api/meus-anuncios/${c.json.id}`, p, { ...DADOS, versao: c.json.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: fotos[0], papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: fotos[1], papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, e.texto).toBe(200);
  return { id: c.json.id as string, versao: e.json.versao as number, fotos };
}

/** Recursos do `dono` que o `outro` vai tentar ler ou mudar. */
const alvo = { rascunho: '', ativo: '', fotoSolta: '', negociacao: '', token: '', versaoRascunho: 0 };

beforeAll(async () => {
  a = await montarAmbiente({ publicacaoAutomatica: false });
  A = await a.criarBff();
  demo = await iniciarBff({ AMBIENTE: 'producao', SITE_ORIGIN: ORIGEM, MODO_DEMO: 'true' });
  dono = await pessoa('Dono Ficticio');
  outro = await pessoa('Outro Ficticio');
  comprador = await pessoa('Comprador Ficticio');
  mod = await pessoa('Moderador Ficticio');
  await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [mod.id]);
  const r = await rascunhoComFotos(dono);
  alvo.rascunho = r.id; alvo.versaoRascunho = r.versao;
  const at = await rascunhoComFotos(dono);
  const env = await h('POST', `/api/meus-anuncios/${at.id}/acoes`, dono, { acao: 'enviar', versao: at.versao });
  expect(env.status, env.texto).toBe(200);
  const ap = await h('POST', `/api/moderacao/anuncios/${at.id}/decisao`, mod, { acao: 'aprovar', versao: env.json.versao, checklist: CHK });
  expect(ap.status, ap.texto).toBe(200);
  alvo.ativo = at.id;
  const int = await h('PUT', `/api/anuncios/${at.id}/interesse`, comprador);
  expect(int.status, int.texto).toBe(204);
  const v = await h('POST', `/api/meus-anuncios/${at.id}/acoes`, dono, { acao: 'vender', versao: ap.json.versao, comprador_id: comprador.id, valor: 9000 });
  expect(v.status, v.texto).toBe(200);
  alvo.negociacao = String((await a.adm.query(`SELECT id FROM balcao.negociacao WHERE anuncio_id = $1`, [at.id])).rows[0].id);
  alvo.fotoSolta = await foto(dono);
  const ex = await h('POST', '/api/conta/exportacoes', dono);
  expect(ex.status, ex.texto).toBe(201);
  alvo.token = String(/exportacoes\/([A-Za-z0-9_-]+)$/.exec(String(ex.json.link))?.[1]);
}, 300_000);
afterAll(async () => {
  await demo?.encerrar();
  await a?.encerrar();
});

/** Caminho com parâmetros válidos no formato (os valores não existem, salvo quando `ids` manda). */
function caminho(r: Rota, ids: Record<string, string> = {}): string {
  const padrao: Record<string, string> = {
    codigo: 'NUM-123456', id: crypto.randomUUID(), contaId: crypto.randomUUID(), token: 'x'.repeat(64),
    nome: 'whatsapp', papel: 'moderador', tipo: r.caminho.startsWith('/textos') ? 'termos' : 'anuncios'
  };
  return `/api${r.caminho.replace(/:([A-Za-z]+)/g, (_, k: string) => ids[k] ?? padrao[k] ?? 'x')}`;
}
/** Corpo VÁLIDO de cada rota, tirado dos exemplos congelados do contrato: assim a recusa vem da proteção, não da validação. */
const EXEMPLOS = (JSON.parse(fs.readFileSync(new URL('../../fixtures/contrato/m1.json', import.meta.url), 'utf8')) as { rotas: Record<string, { valido: { entrada: { corpo?: unknown } } }> }).rotas;
const corpoDe = (r: Rota): unknown => (r.metodo === 'GET' || r.metodo === 'DELETE' ? undefined : (EXEMPLOS[r.id]?.valido.entrada.corpo ?? {}));
const semCors = (x: Resp): string[] => [...x.headers.keys()].filter((k) => k.startsWith('access-control-'));
function cabecalhosSeguros(x: Resp, onde: string): void {
  expect(semCors(x), onde).toEqual([]);
  expect(x.headers.get('x-content-type-options'), onde).toBe('nosniff');
  expect(x.headers.get('content-security-policy') ?? '', onde).toContain("frame-ancestors 'none'");
  expect(x.headers.get('content-security-policy') ?? '', onde).not.toContain('unsafe-inline');
}
const M1 = ROTAS_M1.filter((r) => r.marco === 'M1');
const NAO_PUBLICAS = M1.filter((r) => r.papel !== 'V');

describe('L8: varredura das rotas do contrato M1', () => {
  it('a lista tem as 78 rotas do M1', () => {
    expect(M1.length).toBe(78);
  });

  it('A09: com MODO_DEMO em produção, TODAS as rotas (e OPTIONS) dão 503 no envelope, com cabeçalhos de segurança e sem CORS', async () => {
    for (const r of M1) {
      const x = await http(demo.url, r.metodo, caminho(r), { ...(corpoDe(r) !== undefined ? { corpo: corpoDe(r) } : {}) });
      expect(x.status, r.id).toBe(503);
      expect(typeof x.json.erro?.codigo, r.id).toBe('string');
      cabecalhosSeguros(x, r.id);
      const o = await fetch(`${demo.url}${caminho(r)}`, { method: 'OPTIONS', headers: { origin: 'https://evil.test', 'access-control-request-method': r.metodo } });
      expect([...o.headers.keys()].filter((k) => k.startsWith('access-control-')), `OPTIONS ${r.id}`).toEqual([]);
    }
  });

  it('A40: sem sessão, toda rota não pública recusa (401/403) e nada sai do envelope', async () => {
    for (const r of NAO_PUBLICAS) {
      const x = await chamar(r, null);
      expect([401, 403], `${r.id} → ${x.status} ${x.texto}`).toContain(x.status);
      expect(typeof x.json.erro?.codigo, r.id).toBe('string');
    }
  });

  it('A22/A40: usuário comum recebe 403 em TODAS as rotas de moderação e admin', async () => {
    for (const r of M1.filter((x) => x.papel === 'M' || x.papel === 'A')) {
      const x = await chamar(r, outro);
      expect(x.status, `${r.id} → ${x.texto}`).toBe(403);
    }
  });

  it('A40: moderador recebe 403 em TODAS as rotas de admin', async () => {
    for (const r of M1.filter((x) => x.papel === 'A')) {
      const x = await chamar(r, mod);
      expect(x.status, `${r.id} → ${x.texto}`).toBe(403);
    }
  });

  it('A40: toda rota que muda estado recusa Origin estranho, Origin ausente e falta do token CSRF', async () => {
    const mudam = M1.filter((r) => r.metodo !== 'GET' && r.papel !== 'I');
    expect(mudam.length).toBeGreaterThan(40);
    for (const r of mudam) {
      const quem = r.papel === 'V' ? null : outro;
      for (const origem of ['https://evil.test', `${ORIGEM}.evil.test`, 'null', null]) {
        const x = await chamar(r, quem, { origem });
        expect(x.status, `${r.id} origem=${String(origem)} → ${x.texto}`).toBe(403);
      }
      if (r.csrf === 'token') {
        const x = await chamar(r, quem, { semCsrf: true });
        expect(x.status, `${r.id} sem x-csrf → ${x.texto}`).toBe(403);
      }
    }
  });

  it('A40: rotas internas recusam chamada sem assinatura', async () => {
    for (const r of M1.filter((x) => x.papel === 'I')) {
      const x = await h(r.metodo, caminho(r), null, {});
      expect([401, 403], `${r.id} → ${x.status}`).toContain(x.status);
    }
  });

  it('A15: o outro usuário não lê nem muda NADA do dono por id (todas as rotas com id do dono) e o dono não perde nada', async () => {
    const antes = (await a.adm.query(`SELECT id, estado, versao FROM balcao.anuncio WHERE dono_id = $1 ORDER BY id`, [dono.id])).rows;
    const fotosAntes = Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1`, [dono.id])).rows[0].n);
    const tentativas: Array<[string, string, unknown?]> = [
      ['GET', `/api/meus-anuncios/${alvo.rascunho}`],
      ['PUT', `/api/meus-anuncios/${alvo.rascunho}`, { ...DADOS, versao: alvo.versaoRascunho, declaracao_itens_proibidos: true, fotos: [] }],
      ['PATCH', `/api/meus-anuncios/${alvo.rascunho}/preco`, { preco_centavos: 1, versao: alvo.versaoRascunho }],
      ...['enviar', 'retirar', 'pausar', 'reativar', 'remover', 'descartar', 'confirmar_disponivel', 'corrigir', 'desfazer'].map((acao): [string, string, unknown] =>
        ['POST', `/api/meus-anuncios/${alvo.rascunho}/acoes`, { acao, versao: alvo.versaoRascunho }]),
      ['POST', `/api/meus-anuncios/${alvo.ativo}/acoes`, { acao: 'desfazer', versao: 1 }],
      ['GET', `/api/meus-anuncios/${alvo.ativo}/interessados`],
      ['DELETE', `/api/fotos/${alvo.fotoSolta}`],
      ['GET', `/api/conta/exportacoes/${alvo.token}`],
      ['POST', `/api/negociacoes/${alvo.negociacao}/confirmar`, {}],
      ['POST', `/api/negociacoes/${alvo.negociacao}/avaliacao`, { nota: 5, comentario: 'tentativa alheia' }],
      ['PUT', `/api/meus-anuncios/${alvo.rascunho}`, { ...DADOS, versao: alvo.versaoRascunho, declaracao_itens_proibidos: true,
        fotos: [{ id: alvo.fotoSolta, papel: 'anverso', ordem: 0, alt: 'a' }, { id: alvo.fotoSolta, papel: 'reverso', ordem: 1, alt: 'r' }] }]
    ];
    // garante que nenhuma rota com id de dono (papel D) ficou fora da lista acima
    const cobertas = new Set(tentativas.map(([m, c]) => `${m} ${c.replace(/exportacoes\/[A-Za-z0-9_-]+/, 'exportacoes/:token').replace(/[0-9a-f-]{36}/g, ':id').replace(/^\/api/, '')}`));
    for (const r of M1.filter((x) => x.papel === 'D' && x.caminho.includes(':'))) expect(cobertas.has(r.id), `faltou ${r.id}`).toBe(true);
    for (const [m, c, corpo] of tentativas) {
      const x = await h(m, c, outro, corpo);
      expect([400, 403, 404], `${m} ${c} → ${x.status} ${x.texto}`).toContain(x.status);
      expect(x.texto, `${m} ${c}`).not.toContain(dono.email);
    }
    // a foto solta do dono também não pode virar foto de anúncio do outro
    const meu = await h('POST', '/api/meus-anuncios', outro, DADOS);
    const roubo = await h('PUT', `/api/meus-anuncios/${meu.json.id}`, outro, { ...DADOS, versao: meu.json.versao, declaracao_itens_proibidos: true,
      fotos: [{ id: alvo.fotoSolta, papel: 'anverso', ordem: 0, alt: 'a' }] });
    expect([400, 403, 404, 422], roubo.texto).toContain(roubo.status);
    const depois = (await a.adm.query(`SELECT id, estado, versao FROM balcao.anuncio WHERE dono_id = $1 ORDER BY id`, [dono.id])).rows;
    expect(depois).toEqual(antes);
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1`, [dono.id])).rows[0].n)).toBe(fotosAntes);
    expect(String((await a.adm.query(`SELECT estado FROM balcao.negociacao WHERE id = $1`, [alvo.negociacao])).rows[0].estado)).not.toBe('confirmada');
  });

  it('A40/A05: nenhuma das respostas da varredura tem CORS, falta cabeçalho de segurança ou expõe e-mail alheio', () => {
    expect(todas.length).toBeGreaterThan(300);
    for (const x of todas) cabecalhosSeguros(x, x.texto.slice(0, 80));
    const textos = todas.map((x) => x.texto).join('\n');
    for (const p of [outro, comprador, mod]) expect(textos).not.toContain(p.email);
  });
});
