import { describe, expect, it } from 'vitest';
import { criarAuthSupabase } from '../src/auth-supabase.ts';
import { opcoesReais } from '../src/worker-montar.ts';

const URL_SB = 'https://abcdefghijklmnopqrst.supabase.co';
const CHAVE = 'sb_secret_de_teste_nao_real';
const ID = '0b9e8f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const OUTRO = '1b9e8f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
type Chamada = { metodo: string; caminho: string; h: Headers; corpo: Record<string, unknown> | null };

function falso(resp: (c: Chamada) => Response | Promise<Response>): { f: typeof fetch; chamadas: Chamada[] } {
  const chamadas: Chamada[] = [];
  const f = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const u = new URL(String(url));
    const c: Chamada = {
      metodo: init.method ?? 'GET', caminho: u.pathname.replace('/auth/v1', '') + u.search, h: new Headers(init.headers),
      corpo: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
    };
    chamadas.push(c);
    return resp(c);
  }) as typeof fetch;
  return { f, chamadas };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const auth = (f: typeof fetch, site?: string) => criarAuthSupabase({ url: URL_SB, chaveSecreta: CHAVE, fetch: f, ...(site ? { site } : {}) });

describe('Auth real do Supabase (L2B2, regras da R3)', () => {
  it('login: chave secreta e IP repassado em Sb-Forwarded-For; 200 devolve id e acesso', async () => {
    const { f, chamadas } = falso(() => json({ access_token: 'tk', user: { id: ID.toUpperCase() } }));
    expect(await auth(f).entrar('a@exemplo.com.br', 'senha-longa-123', '203.0.113.9')).toEqual({ tipo: 'ok', userId: ID, acesso: 'tk' });
    const c = chamadas[0] as Chamada;
    expect(c.caminho).toBe('/token?grant_type=password');
    expect(c.h.get('apikey')).toBe(CHAVE);
    expect(c.h.get('sb-forwarded-for')).toBe('203.0.113.9');
    expect(c.corpo).toEqual({ email: 'a@exemplo.com.br', password: 'senha-longa-123' });
  });

  it('login: 400 = recusada; 429, 5xx, rede e 200 malformado = indefinido (não contam nos limites)', async () => {
    expect(await auth(falso(() => json({ error_code: 'invalid_credentials' }, 400)).f).entrar('a@x.com', 's')).toEqual({ tipo: 'recusada', http: 400 });
    expect(await auth(falso(() => json({}, 429)).f).entrar('a@x.com', 's')).toEqual({ tipo: 'indefinido', http: 429 });
    expect(await auth(falso(() => json({}, 502)).f).entrar('a@x.com', 's')).toEqual({ tipo: 'indefinido', http: 502 });
    expect(await auth(falso(() => json({ access_token: 'tk' })).f).entrar('a@x.com', 's')).toEqual({ tipo: 'indefinido', http: 200 });
    expect(await auth((() => Promise.reject(new Error('rede'))) as unknown as typeof fetch).entrar('a@x.com', 's')).toEqual({ tipo: 'indefinido' });
  });

  it('sem IP, não manda Sb-Forwarded-For', async () => {
    const { f, chamadas } = falso(() => json({}, 400));
    await auth(f).entrar('a@x.com', 's', null);
    expect((chamadas[0] as Chamada).h.get('sb-forwarded-for')).toBeNull();
  });

  it('sair: 204 e 403 session_not_found = encerrada; 403 de outro tipo, 500 e rede = não confirmado', async () => {
    const { f, chamadas } = falso(() => new Response(null, { status: 204 }));
    expect(await auth(f).sair('tk-usuario')).toBe(true);
    expect((chamadas[0] as Chamada).caminho).toBe('/logout?scope=local');
    expect((chamadas[0] as Chamada).h.get('authorization')).toBe('Bearer tk-usuario');
    expect(await auth(falso(() => json({ error_code: 'session_not_found' }, 403)).f).sair('t')).toBe(true);
    expect(await auth(falso(() => json({ error_code: 'bad_jwt' }, 403)).f).sair('t')).toBe(false);
    expect(await auth(falso(() => json({}, 500)).f).sair('t')).toBe(false);
  });

  it('convite novo: /invite com o link de volta para o site; devolve o id', async () => {
    const { f, chamadas } = falso(() => json({ id: ID, email: 'n@x.com' }));
    expect(await auth(f, 'https://balcao.exemplo.com.br/').convidar('n@x.com')).toEqual({ userId: ID });
    expect((chamadas[0] as Chamada).caminho).toBe(`/invite?redirect_to=${encodeURIComponent('https://balcao.exemplo.com.br/confirmar')}`);
  });

  it('pendente já confirmado (422 email_exists): id pelo link administrativo e envio do magiclink, nessa ordem', async () => {
    const { f, chamadas } = falso((c) => {
      if (c.caminho.startsWith('/invite')) return json({ error_code: 'email_exists' }, 422);
      if (c.caminho === '/admin/generate_link') return json({ id: ID, action_link: 'x' });
      return json({});
    });
    expect(await auth(f).convidar('n@x.com')).toEqual({ userId: ID });
    expect(chamadas.map((c) => c.caminho)).toEqual(['/invite', '/admin/generate_link', '/otp']);
    expect(chamadas[1]?.corpo).toEqual({ type: 'magiclink', email: 'n@x.com' });
    expect(chamadas[2]?.corpo).toEqual({ email: 'n@x.com', create_user: false });
  });

  it('convite: outro 422, falha do envio do magiclink ou resposta sem id = null', async () => {
    expect(await auth(falso(() => json({ error_code: 'validation_failed' }, 422)).f).convidar('n@x.com')).toBeNull();
    expect(await auth(falso((c) => (c.caminho.startsWith('/invite') ? json({ error_code: 'email_exists' }, 422) : c.caminho === '/otp' ? json({}, 429) : json({ id: ID }))).f).convidar('n@x.com')).toBeNull();
    expect(await auth(falso(() => json({ email: 'n@x.com' })).f).convidar('n@x.com')).toBeNull();
  });

  it('recuperação: /recover com IP; só 200 conta como enviado', async () => {
    const { f, chamadas } = falso(() => json({}));
    expect(await auth(f).recuperar('a@x.com', '198.51.100.1')).toBe(true);
    expect((chamadas[0] as Chamada).h.get('sb-forwarded-for')).toBe('198.51.100.1');
    expect(await auth(falso(() => json({}, 429)).f).recuperar('a@x.com')).toBe(false);
  });

  it('link: confere o tipo certo, encerra na hora a sessão que o Auth abriu e devolve o id', async () => {
    const { f, chamadas } = falso((c) => (c.caminho === '/verify' ? json({ access_token: 'tk-link', user: { id: ID } }) : new Response(null, { status: 204 })));
    expect(await auth(f).verificarLink('hash-de-teste-0123456789', 'recuperacao', '203.0.113.9')).toEqual({ tipo: 'ok', userId: ID });
    expect(chamadas[0]?.corpo).toEqual({ type: 'recovery', token_hash: 'hash-de-teste-0123456789' });
    expect(chamadas[1]?.caminho).toBe('/logout?scope=local');
    expect(chamadas[1]?.h.get('authorization')).toBe('Bearer tk-link');
  });

  it('link de convite: tenta invite e depois magiclink (conclusão de pendente confirmado)', async () => {
    const { f, chamadas } = falso((c) => {
      if (c.caminho === '/verify') return c.corpo?.type === 'invite' ? json({ error_code: 'otp_expired' }, 403) : json({ access_token: 't', user: { id: ID } });
      return new Response(null, { status: 204 });
    });
    expect(await auth(f).verificarLink('hash-de-teste-0123456789', 'convite')).toEqual({ tipo: 'ok', userId: ID });
    expect(chamadas.filter((c) => c.caminho === '/verify').map((c) => c.corpo?.type)).toEqual(['invite', 'magiclink']);
  });

  it('link: inválido nos dois tipos = invalido; 429/5xx/rede = indisponivel; logout não confirmado = indisponivel; tipo desconhecido não chama', async () => {
    expect(await auth(falso(() => json({ error_code: 'otp_expired' }, 403)).f).verificarLink('h', 'convite')).toEqual({ tipo: 'invalido' });
    expect(await auth(falso(() => json({}, 429)).f).verificarLink('h', 'convite')).toEqual({ tipo: 'indisponivel' });
    expect(await auth(falso(() => json({}, 503)).f).verificarLink('h', 'troca_email')).toEqual({ tipo: 'indisponivel' });
    const semLogout = falso((c) => (c.caminho === '/verify' ? json({ access_token: 't', user: { id: ID } }) : json({}, 500)));
    expect(await auth(semLogout.f).verificarLink('h', 'recuperacao')).toEqual({ tipo: 'indisponivel' });
    const nenhuma = falso(() => json({}));
    expect(await auth(nenhuma.f).verificarLink('h', 'signup')).toEqual({ tipo: 'invalido' });
    expect(nenhuma.chamadas).toHaveLength(0);
  });

  it('admin: usuário, senha e exclusão (404 = já não existe); id fora do formato nem chama', async () => {
    const { f, chamadas } = falso((c) => (c.metodo === 'GET' ? json({ id: ID, email: 'a@x.com' }) : c.metodo === 'DELETE' ? json({}, 404) : json({ id: ID })));
    const a = auth(f);
    expect(await a.usuario(ID)).toEqual({ email: 'a@x.com' });
    expect(await a.definirSenha(ID, 'senha-longa-nova')).toBe(true);
    expect(chamadas[1]?.corpo).toEqual({ password: 'senha-longa-nova' });
    expect(await a.apagarUsuario(ID)).toBe(true);
    const n = chamadas.length;
    expect(await a.usuario('../admin')).toBeNull();
    expect(await a.apagarUsuario('x')).toBe(false);
    expect(chamadas).toHaveLength(n);
  });

  it('troca de e-mail: entra com a senha, pede PUT /user com o token da pessoa e sai; o token não sai do adaptador', async () => {
    const { f, chamadas } = falso((c) => {
      if (c.caminho.startsWith('/token')) return json({ access_token: 'tk-troca', user: { id: ID } });
      if (c.caminho.startsWith('/user')) return json({ id: ID });
      return new Response(null, { status: 204 });
    });
    expect(await auth(f, 'https://balcao.exemplo.com.br').trocarEmail(ID, 'nova@x.com', { email: 'a@x.com', senha: 's', ip: '203.0.113.9' })).toBe(true);
    expect(chamadas.map((c) => c.metodo + ' ' + c.caminho.split('?')[0])).toEqual(['POST /token', 'PUT /user', 'POST /logout']);
    expect(chamadas[1]?.h.get('authorization')).toBe('Bearer tk-troca');
    expect(chamadas[1]?.corpo).toEqual({ email: 'nova@x.com' });
  });

  it('troca de e-mail: sem senha, senha recusada, outra pessoa ou falha do PUT = false (e a sessão aberta é encerrada)', async () => {
    expect(await auth(falso(() => json({})).f).trocarEmail(ID, 'n@x.com')).toBe(false);
    expect(await auth(falso(() => json({}, 400)).f).trocarEmail(ID, 'n@x.com', { email: 'a@x.com', senha: 's' })).toBe(false);
    const outra = falso((c) => (c.caminho.startsWith('/token') ? json({ access_token: 't', user: { id: OUTRO } }) : new Response(null, { status: 204 })));
    expect(await auth(outra.f).trocarEmail(ID, 'n@x.com', { email: 'a@x.com', senha: 's' })).toBe(false);
    expect(outra.chamadas.map((c) => c.caminho.split('?')[0])).toEqual(['/token', '/logout']);
    const put = falso((c) => (c.caminho.startsWith('/token') ? json({ access_token: 't', user: { id: ID } }) : c.caminho.startsWith('/user') ? json({}, 422) : new Response(null, { status: 204 })));
    expect(await auth(put.f).trocarEmail(ID, 'n@x.com', { email: 'a@x.com', senha: 's' })).toBe(false);
    expect(put.chamadas.at(-1)?.caminho).toBe('/logout?scope=local');
  });

  it('montagem do Worker: com Supabase válido, o Auth real entra; sem ele, nenhum Auth', () => {
    expect(opcoesReais({ SUPABASE_URL: URL_SB, SUPABASE_SECRET_KEY: CHAVE }).auth).toBeDefined();
    expect(opcoesReais({ SUPABASE_URL: 'https://x.exemplo.com', SUPABASE_SECRET_KEY: CHAVE }).auth).toBeUndefined();
  });
});
