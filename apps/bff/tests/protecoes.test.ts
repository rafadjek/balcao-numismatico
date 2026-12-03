import { describe, expect, it } from 'vitest';
import { appDeTeste, envValido, envelope, fluxo, ORIGEM, pedido, semCors, TOKEN_SESSAO } from './suporte.ts';
import { csrfDe } from '../src/sessao.ts';
import { ipHmac, normalizarIp } from '../src/ip.ts';
import { lerConfig } from '../src/config.ts';
import { limitarFluxo } from '../src/protecoes.ts';

const app = appDeTeste();
const env = envValido();
const chamar = (caminho: string, p?: Parameters<typeof pedido>[1], e: Record<string, unknown> | undefined = env) => app.request(...pedido(caminho, p), e);
const corpoOk = JSON.stringify({ nome: 'ana' });

describe('GET /api/saude', () => {
  it('responde ok, no contrato', async () => {
    const r = await chamar('/api/saude', { metodo: 'GET' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ estado: 'ok', versao: '0.1.0' });
  });
});

describe('503: configuração inválida, ausente ou MODO_DEMO em produção (C6/A09)', () => {
  const casos: [string, Record<string, unknown> | undefined][] = [
    ['ambiente sem variáveis (null)', null as unknown as Record<string, unknown>],
    ['objeto vazio', {}],
    ['AMBIENTE ausente', envValido({ AMBIENTE: undefined })],
    ['AMBIENTE desconhecido', envValido({ AMBIENTE: 'qualquer' })],
    ['SITE_ORIGIN ausente', envValido({ SITE_ORIGIN: undefined })],
    ['SITE_ORIGIN com barra final', envValido({ SITE_ORIGIN: `${ORIGEM}/` })],
    ['SITE_ORIGIN com caminho', envValido({ SITE_ORIGIN: `${ORIGEM}/x` })],
    ['SITE_ORIGIN http em produção', envValido({ AMBIENTE: 'producao', SITE_ORIGIN: 'http://balcao.exemplo.test' })],
    ['TICK_HMAC curta', envValido({ TICK_HMAC: 'curta' })],
    ['LIMITE_HMAC_CHAVE ausente', envValido({ LIMITE_HMAC_CHAVE: undefined })],
    ['SUPABASE_URL malformada', envValido({ SUPABASE_URL: 'nao-e-url' })],
    ['MODO_DEMO=true em produção', envValido({ AMBIENTE: 'producao', MODO_DEMO: 'true' })],
    ['MODO_DEMO=false em produção (existir basta)', envValido({ AMBIENTE: 'producao', MODO_DEMO: 'false' })],
    ['MODO_DEMO vazio em produção', envValido({ AMBIENTE: 'producao', MODO_DEMO: '' })],
    ['MODO_DEMO em preview', envValido({ AMBIENTE: 'preview', MODO_DEMO: 'true' })],
    ['MODO_DEMO com valor estranho fora de produção', envValido({ MODO_DEMO: 'talvez' })]
  ];
  const rotas: [string, string][] = [
    ['GET', '/api/saude'],
    ['GET', '/api/teste/leitura'],
    ['GET', '/api/inexistente'],
    ['GET', '/'],
    ['OPTIONS', '/api/saude'],
    ['POST', '/api/interno/tick'],
    ['POST', '/api/teste/corpo'],
    ['DELETE', '/api/teste/corpo']
  ];
  for (const [nome, e] of casos) {
    it(`${nome}: todas as rotas dão 503 no envelope, sem CORS`, async () => {
      for (const [metodo, caminho] of rotas) {
        const r = await chamar(caminho, { metodo, origem: ORIGEM }, e);
        expect(r.status, `${metodo} ${caminho}`).toBe(503);
        const corpo = await envelope(r);
        expect(corpo.erro.codigo).toBe('INDISPONIVEL');
        expect(JSON.stringify(corpo)).not.toMatch(/MODO_DEMO|SITE_ORIGIN|HMAC/);
        semCors(r);
        expect(r.headers.get('content-security-policy')).toBeTruthy();
      }
    });
  }
  it('MODO_DEMO é aceito (true/false) fora de produção e a rota responde 200', async () => {
    expect((await chamar('/api/saude', { metodo: 'GET' }, envValido({ MODO_DEMO: 'true' }))).status).toBe(200);
    expect(lerConfig(envValido({ AMBIENTE: 'local', SITE_ORIGIN: 'http://127.0.0.1:5173', MODO_DEMO: 'false' })).ok).toBe(true);
  });
  it('produção válida (https, sem MODO_DEMO) funciona', async () => {
    expect((await chamar('/api/saude', { metodo: 'GET' }, envValido({ AMBIENTE: 'producao' }))).status).toBe(200);
  });
  it('a configuração é lida a cada requisição: corrige o ambiente e volta ao normal', async () => {
    expect((await chamar('/api/saude', { metodo: 'GET' }, {})).status).toBe(503);
    expect((await chamar('/api/saude', { metodo: 'GET' })).status).toBe(200);
  });
});

describe('404 uniforme', () => {
  it('rota inexistente, método errado e OPTIONS têm o mesmo envelope', async () => {
    const lista: [string, string][] = [
      ['GET', '/api/nao-existe'],
      ['GET', '/api/saude/extra'],
      ['GET', '/qualquer/coisa'],
      ['GET', '/api/anuncios/%23NUM-9999'],
      ['OPTIONS', '/api/saude'],
      ['OPTIONS', '/api/nao-existe'],
      ['POST', '/api/nao-existe'],
      ['PUT', '/api/saude']
    ];
    const vistos = new Set<string>();
    for (const [m, p] of lista) {
      const r = await chamar(p, { metodo: m, corpo: m === 'POST' || m === 'PUT' ? corpoOk : undefined });
      expect(r.status, `${m} ${p}`).toBe(404);
      const e = await envelope(r);
      expect(e.erro.codigo).toBe('NAO_ENCONTRADO');
      vistos.add(JSON.stringify({ ...e, requisicao_id: 'x' }));
      semCors(r);
    }
    expect(vistos.size).toBe(1);
  });
});

describe('400: JSON inválido ou fora do contrato', () => {
  const ruins: [string, string][] = [
    ['JSON truncado', '{"nome":'],
    ['texto puro', 'abc'],
    ['campo extra', '{"nome":"a","extra":1}'],
    ['tipo errado', '{"nome":5}'],
    ['campo ausente', '{}'],
    ['nulo', 'null'],
    ['lista', '[]'],
    ['texto longo demais', JSON.stringify({ nome: 'x'.repeat(21) })]
  ];
  for (const [nome, corpo] of ruins) {
    it(nome, async () => {
      const r = await chamar('/api/teste/corpo', { corpo });
      expect(r.status).toBe(400);
      expect((await envelope(r)).erro.codigo).toBe('VALIDACAO');
    });
  }
  it('UTF-8 inválido', async () => {
    const r = await chamar('/api/teste/corpo', { corpo: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) });
    expect(r.status).toBe(400);
  });
  it('corpo vazio (Content-Length 0) em rota que exige corpo', async () => {
    const r = await chamar('/api/teste/corpo', {});
    expect(r.status).toBe(400);
    expect((await envelope(r)).erro.codigo).toBe('VALIDACAO');
  });
  it('Content-Length diferente dos bytes lidos ou malformado', async () => {
    expect((await chamar('/api/teste/corpo', { corpo: corpoOk, cl: '5' })).status).toBe(400);
    expect((await chamar('/api/teste/corpo', { corpo: corpoOk, cl: '9999' })).status).toBe(400);
    expect((await chamar('/api/teste/corpo', { corpo: corpoOk, cl: 'abc' })).status).toBe(400);
  });
  it('corpo válido passa nos três métodos com corpo', async () => {
    for (const metodo of ['POST', 'PUT', 'PATCH']) {
      const r = await chamar('/api/teste/corpo', { metodo, corpo: corpoOk });
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ nome: 'ana' });
    }
  });
});

describe('411, 413 e 415', () => {
  it('411: POST, PUT e PATCH sem Content-Length (corpo em fluxo)', async () => {
    for (const metodo of ['POST', 'PUT', 'PATCH']) {
      const r = await chamar('/api/teste/corpo', { metodo, corpo: fluxo(10), cl: null });
      expect(r.status, metodo).toBe(411);
      expect((await envelope(r)).erro.codigo).toBe('CONTENT_LENGTH_OBRIGATORIO');
    }
  });
  it('411: DELETE com Transfer-Encoding e sem Content-Length', async () => {
    const r = await chamar('/api/teste/corpo', { metodo: 'DELETE', cl: null, cab: { 'transfer-encoding': 'chunked' } });
    expect(r.status).toBe(411);
  });
  it('DELETE sem corpo passa', async () => {
    expect((await chamar('/api/teste/corpo', { metodo: 'DELETE' })).status).toBe(200);
  });
  it('411 vale também para rota inexistente e para /api/fotos', async () => {
    expect((await chamar('/api/nao-existe', { corpo: fluxo(5), cl: null })).status).toBe(411);
    expect((await chamar('/api/fotos', { corpo: fluxo(5), cl: null, tipo: 'image/png' })).status).toBe(411);
  });
  it('413: Content-Length acima de 1 MiB, recusado antes de ler', async () => {
    const r = await chamar('/api/teste/corpo', { corpo: fluxo(1024 * 1024 + 1), cl: String(1024 * 1024 + 1) });
    expect(r.status).toBe(413);
    expect((await envelope(r)).erro.codigo).toBe('CORPO_GRANDE');
  });
  it('413: bytes lidos acima do limite mesmo com Content-Length mentindo', async () => {
    expect((await chamar('/api/teste/corpo', { corpo: fluxo(3 * 1024 * 1024), cl: '100' })).status).toBe(413);
  });
  it('exatamente 1 MiB não é 413 (cai na validação)', async () => {
    const r = await chamar('/api/teste/corpo', { corpo: new Uint8Array(1024 * 1024).fill(32) });
    expect(r.status).toBe(400);
  });
  it('/api/fotos: 1 MiB+1 não é 413, 8 MiB+1 declarado é 413 sem ler o corpo', async () => {
    const a = await chamar('/api/fotos', { corpo: new Uint8Array(1024 * 1024 + 1), tipo: 'image/jpeg' });
    expect(a.status).toBe(404);
    const b = await chamar('/api/fotos', { corpo: fluxo(8 * 1024 * 1024 + 1), cl: String(8 * 1024 * 1024 + 1), tipo: 'image/jpeg' });
    expect(b.status).toBe(413);
  });
  it('fluxo da foto (plano B de D1): passa adiante sem copiar; corta ao passar do declarado e acusa corpo curto', async () => {
    const ler = async (f: ReadableStream<Uint8Array>) => { let n = 0; for await (const p of f as unknown as AsyncIterable<Uint8Array>) n += p.byteLength; return n; };
    const certo = limitarFluxo(fluxo(300_000) as ReadableStream<Uint8Array<ArrayBuffer>>, 300_000);
    expect(await ler(certo.fluxo)).toBe(300_000);
    expect(certo.falha()).toBeNull();
    const grande = limitarFluxo(fluxo(9 * 1024 * 1024) as ReadableStream<Uint8Array<ArrayBuffer>>, 100);
    await expect(ler(grande.fluxo)).rejects.toThrow();
    expect(grande.falha()).toBe('grande');
    const curto = limitarFluxo(fluxo(50) as ReadableStream<Uint8Array<ArrayBuffer>>, 100);
    await expect(ler(curto.fluxo)).rejects.toThrow();
    expect(curto.falha()).toBe('curto');
  });
  it('/api/fotos exige imagem; imagem em rota JSON é 415', async () => {
    expect((await chamar('/api/fotos', { corpo: corpoOk })).status).toBe(415);
    expect((await chamar('/api/teste/corpo', { corpo: 'x', tipo: 'image/png' })).status).toBe(415);
  });
  const tipos: [string, string | null][] = [
    ['text/plain', 'text/plain'],
    ['formulário', 'application/x-www-form-urlencoded'],
    ['multipart', 'multipart/form-data; boundary=x'],
    ['json com sufixo', 'application/json-patch+json'],
    ['json com charset errado', 'application/json; charset=latin1'],
    ['sem tipo', null],
    ['vazio', '']
  ];
  for (const [nome, tipo] of tipos) {
    it(`415: ${nome}`, async () => {
      const r = await chamar('/api/teste/corpo', { corpo: corpoOk, tipo });
      expect(r.status).toBe(415);
      expect((await envelope(r)).erro.codigo).toBe('TIPO_NAO_SUPORTADO');
    });
  }
  it('JSON com charset=utf-8 é aceito', async () => {
    expect((await chamar('/api/teste/corpo', { corpo: corpoOk, tipo: 'application/json; charset=utf-8' })).status).toBe(200);
  });
});

describe('Origin exato em métodos que alteram', () => {
  const ruins: [string, string | null][] = [
    ['ausente', null],
    ['"null"', 'null'],
    ['vazia', ''],
    ['outra origem', 'https://evil.test'],
    ['prefixo parecido', `${ORIGEM}.evil.test`],
    ['sufixo parecido', `https://evil.${ORIGEM.slice(8)}`],
    ['subdomínio', 'https://x.balcao.exemplo.test'],
    ['http no lugar de https', 'http://balcao.exemplo.test'],
    ['porta extra', `${ORIGEM}:8443`],
    ['barra final', `${ORIGEM}/`],
    ['caixa diferente', ORIGEM.toUpperCase()],
    ['duas origens', `${ORIGEM}, https://evil.test`],
    ['userinfo', 'https://balcao.exemplo.test@evil.test']
  ];
  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const [nome, origem] of ruins) {
      it(`${metodo} com Origin ${nome}: 403`, async () => {
        const r = await chamar('/api/teste/corpo', { metodo, origem, corpo: metodo === 'DELETE' ? undefined : corpoOk });
        expect(r.status).toBe(403);
        expect((await envelope(r)).erro.codigo).toBe('CSRF_INVALIDO');
        semCors(r);
      });
    }
  }
  it('Origin exato passa; GET não exige Origin', async () => {
    expect((await chamar('/api/teste/corpo', { corpo: corpoOk })).status).toBe(200);
    expect((await chamar('/api/teste/leitura', { metodo: 'GET', origem: null })).status).toBe(200);
    expect((await chamar('/api/teste/leitura', { metodo: 'GET', origem: 'https://evil.test' })).status).toBe(200);
  });
  it('Origin é checada antes de tudo: sem Origin nem o 411 nem o 404 aparecem', async () => {
    expect((await chamar('/api/nao-existe', { origem: null, corpo: fluxo(5), cl: null })).status).toBe(403);
  });
  it('/api/interno/*: sem Origin passa à assinatura (401); com Origin de navegador, 403', async () => {
    const a = await chamar('/api/interno/tick', { origem: null, corpo: '{"lote":1}' });
    expect(a.status).toBe(401);
    expect((await envelope(a)).erro.codigo).toBe('ASSINATURA_INVALIDA');
    expect((await chamar('/api/interno/tick', { origem: ORIGEM, corpo: '{"lote":1}' })).status).toBe(403);
  });
});

describe('CSRF com sessão simulada', () => {
  it('sem sessão: 401', async () => {
    const r = await chamar('/api/teste/csrf', {});
    expect(r.status).toBe(401);
    expect((await envelope(r)).erro.codigo).toBe('NAO_AUTENTICADO');
  });
  it('sessão sem X-CSRF, vazio, errado, de outra sessão e com tamanho diferente: 403', async () => {
    const outro = await csrfDe('b'.repeat(64));
    for (const x of [undefined, '', 'zzz', outro, `${await csrfDe(TOKEN_SESSAO)}0`]) {
      const cab: Record<string, string> = { 'x-sessao-teste': TOKEN_SESSAO };
      if (x !== undefined) cab['x-csrf'] = x;
      const r = await chamar('/api/teste/csrf', { cab });
      expect(r.status).toBe(403);
      expect((await envelope(r)).erro.codigo).toBe('CSRF_INVALIDO');
    }
  });
  it('X-CSRF correto passa; Origin errada ainda é recusada antes do CSRF', async () => {
    const cab = { 'x-sessao-teste': TOKEN_SESSAO, 'x-csrf': await csrfDe(TOKEN_SESSAO) };
    expect((await chamar('/api/teste/csrf', { cab })).status).toBe(200);
    expect((await chamar('/api/teste/csrf', { cab, origem: 'https://evil.test' })).status).toBe(403);
  });
});

describe('cabeçalhos de segurança e CORS', () => {
  const respostas = async () => {
    const lista: [string, Response][] = [];
    const add = async (nome: string, p: Response | Promise<Response>) => lista.push([nome, await p]);
    await add('saude', chamar('/api/saude', { metodo: 'GET' }));
    await add('404', chamar('/api/xyz', { metodo: 'GET' }));
    await add('404-fora-api', chamar('/xyz', { metodo: 'GET' }));
    await add('400', chamar('/api/teste/corpo', { corpo: '{' }));
    await add('403', chamar('/api/teste/corpo', { origem: 'https://evil.test', corpo: corpoOk }));
    await add('413', chamar('/api/teste/corpo', { corpo: fluxo(2 * 1024 * 1024), cl: String(2 * 1024 * 1024) }));
    await add('500', chamar('/api/teste/erro', { metodo: 'GET' }));
    await add('503', chamar('/api/saude', { metodo: 'GET' }, {}));
    await add('options', chamar('/api/saude', { metodo: 'OPTIONS' }));
    await add('options-preflight', chamar('/api/teste/corpo', { metodo: 'OPTIONS', origem: 'https://evil.test', cab: { 'access-control-request-method': 'POST' } }));
    await add('options-rota-que-tenta-cors', chamar('/api/teste/cors', { metodo: 'OPTIONS', origem: 'https://evil.test' }));
    await add('get-rota-que-tenta-cors', chamar('/api/teste/cors', { metodo: 'GET' }));
    return lista;
  };
  it('todas as respostas levam CSP sem unsafe-inline, nosniff, DENY, Referrer-Policy, Permissions-Policy e HSTS', async () => {
    for (const [nome, r] of await respostas()) {
      const csp = r.headers.get('content-security-policy') ?? '';
      expect(csp, nome).toContain("frame-ancestors 'none'");
      expect(csp, nome).toContain("default-src 'self'");
      expect(csp, nome).toContain("script-src 'self'");
      expect(csp, nome).not.toContain('unsafe-inline');
      expect(csp, nome).not.toContain('unsafe-eval');
      expect(r.headers.get('x-content-type-options'), nome).toBe('nosniff');
      expect(r.headers.get('x-frame-options'), nome).toBe('DENY');
      expect(r.headers.get('referrer-policy'), nome).toBe('no-referrer');
      expect(r.headers.get('permissions-policy'), nome).toContain('camera=()');
      expect(r.headers.get('strict-transport-security'), nome).toMatch(/max-age=\d{7,}/);
    }
  });
  it('Cache-Control no-store em tudo sob /api (inclusive erros)', async () => {
    for (const [nome, r] of await respostas()) {
      if (nome === '404-fora-api') continue;
      expect(r.headers.get('cache-control'), nome).toBe('no-store');
    }
  });
  it('nenhuma resposta tem Access-Control-*, nem quando a rota tenta (GET e OPTIONS)', async () => {
    for (const [, r] of await respostas()) semCors(r);
  });
  it('erro interno não vaza a mensagem e usa o envelope 500', async () => {
    const r = await chamar('/api/teste/erro', { metodo: 'GET' });
    expect(r.status).toBe(500);
    expect(JSON.stringify(await envelope(r))).not.toContain('segredo-interno');
  });
  it('requisicao_id é um UUID novo a cada resposta', async () => {
    const a = await envelope(await chamar('/api/x', { metodo: 'GET' }));
    const b = await envelope(await chamar('/api/x', { metodo: 'GET' }));
    expect(a.requisicao_id).not.toBe(b.requisicao_id);
  });
});

describe('IP confiável e HMAC', () => {
  it('vem só do adaptador: X-Forwarded-For, CF-Connecting-IP e Forwarded do cliente são ignorados', async () => {
    const base = await (await chamar('/api/teste/ip', { metodo: 'GET' })).json();
    const forjado = await (
      await chamar('/api/teste/ip', {
        metodo: 'GET',
        cab: { 'x-forwarded-for': '198.51.100.1', 'cf-connecting-ip': '198.51.100.2', forwarded: 'for=198.51.100.3', 'x-real-ip': '198.51.100.4' }
      })
    ).json();
    expect(forjado).toEqual(base);
    expect((base as { ip: string }).ip).toBe(await ipHmac('203.0.113.9', env.LIMITE_HMAC_CHAVE as string));
  });
  it('HMAC depende da chave e agrupa IPv6 em /64', async () => {
    const k1 = 'k'.repeat(32);
    expect(await ipHmac('203.0.113.9', k1)).not.toBe(await ipHmac('203.0.113.9', 'j'.repeat(32)));
    expect(await ipHmac('2001:db8:1:2::1', k1)).toBe(await ipHmac('2001:db8:1:2:ffff:ffff:ffff:ffff', k1));
    expect(await ipHmac('2001:db8:1:2::1', k1)).not.toBe(await ipHmac('2001:db8:1:3::1', k1));
    expect(normalizarIp('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(await ipHmac('203.0.113.9', k1)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('sem IP do adaptador usa um valor fixo, nunca o cabeçalho', async () => {
    const semIp = appDeTeste({ ipConfiavel: () => null });
    const r = await semIp.request(...pedido('/api/teste/ip', { metodo: 'GET', cab: { 'x-forwarded-for': '198.51.100.1' } }), env);
    expect((await r.json()) as { ip: string }).toEqual({ ip: await ipHmac('desconhecido', env.LIMITE_HMAC_CHAVE as string) });
  });
});
