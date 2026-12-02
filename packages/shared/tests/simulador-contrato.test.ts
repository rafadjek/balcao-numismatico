import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { EnvelopeErro, ROTAS_M1, type Rota } from '../src/contratos';

const RAIZ = join(__dirname, '..', '..', '..');
const SERVIDOR = join(RAIZ, 'tests', 'simuladores', 'contrato', 'servidor.ts');
const fx = JSON.parse(readFileSync(join(RAIZ, 'tests', 'fixtures', 'contrato', 'm1.json'), 'utf8')) as {
  rotas: Record<string, { valido: Ex; invalido: Ex }>;
};
interface Ex { entrada: { corpo?: unknown; query?: Record<string, string>; params?: Record<string, string>; cabecalhos?: Record<string, string> }; status: number; saida?: unknown }

let filho: ChildProcess;
let url = '';
let pid = 0;
const saidaFilho: string[] = [];

function iniciar(): Promise<void> {
  // Ambiente mínimo: nenhuma variável de segredo chega ao simulador.
  filho = spawn(process.execPath, [SERVIDOR, '--porta', '0', '--encerrar-ao-fechar-stdin', '--vida-max-s', '120'], {
    cwd: RAIZ,
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', DATABASE_URL: '', META_ACCESS_TOKEN: '', META_PAGE_ID: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  return new Promise((ok, falha) => {
    const t = setTimeout(() => falha(new Error('simulador não iniciou: ' + saidaFilho.join(''))), 20_000);
    filho.stderr!.on('data', (b: Buffer) => saidaFilho.push(b.toString()));
    filho.stdout!.on('data', (b: Buffer) => {
      saidaFilho.push(b.toString());
      const m = b.toString().match(/\{.*"escutando".*\}/);
      if (m) {
        const j = JSON.parse(m[0]) as { escutando: string; pid: number };
        url = j.escutando;
        pid = j.pid;
        clearTimeout(t);
        ok();
      }
    });
    filho.once('exit', (c) => falha(new Error(`saiu cedo (${c}): ${saidaFilho.join('')}`)));
  });
}

function pedido(r: Rota, e: Ex['entrada']) {
  let caminho = r.caminho;
  for (const [k, v] of Object.entries(e.params ?? {})) caminho = caminho.replace(`:${k}`, encodeURIComponent(v));
  const qs = new URLSearchParams(e.query ?? {}).toString();
  const cab: Record<string, string> = { ...(e.cabecalhos ?? {}) };
  let body: string | Blob | undefined;
  if (r.binario) {
    body = new Blob([new Uint8Array(Number(cab['content-length'] ?? 16))]);
    delete cab['content-length'];
  } else if (e.corpo !== undefined) {
    body = JSON.stringify(e.corpo);
    cab['content-type'] = 'application/json';
  }
  return { href: `${url}/api${caminho}${qs ? '?' + qs : ''}`, init: { method: r.metodo, headers: cab, body } };
}
async function chamar(r: Rota, e: Ex['entrada'], extra: Record<string, string> = {}) {
  const p = pedido(r, e);
  const resp = await fetch(p.href, { ...p.init, headers: { ...p.init.headers, ...extra } });
  const texto = await resp.text();
  return { resp, corpo: texto ? JSON.parse(texto) : null };
}

beforeAll(async () => {
  await iniciar();
}, 30_000);
afterAll(() => {
  if (filho && filho.exitCode === null) filho.kill();
});

describe('simular:contrato', () => {
  it('escuta só em 127.0.0.1, em porta livre', async () => {
    const u = new URL(url);
    expect(u.hostname).toBe('127.0.0.1');
    expect(Number(u.port)).toBeGreaterThan(0);
    const externo = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
    if (externo) {
      await expect(fetch(`http://${externo.address}:${u.port}/api/saude`, { signal: AbortSignal.timeout(3000) })).rejects.toThrow();
    }
  });

  it('responde com o exemplo válido de cada rota do M1 e valida a saída', async () => {
    for (const r of ROTAS_M1) {
      const ex = fx.rotas[r.id]!.valido;
      const { resp, corpo } = await chamar(r, ex.entrada);
      expect(resp.status, r.id).toBe(ex.status);
      expect(corpo, r.id).toEqual(ex.saida ?? null);
      expect(resp.headers.get('cache-control'), r.id).toBe('no-store');
      expect([...resp.headers.keys()].filter((k) => k.startsWith('access-control-')), r.id).toEqual([]);
    }
  });

  it('entrada inválida dá 400 no envelope de erro (415 para tipo de foto errado)', async () => {
    for (const r of ROTAS_M1) {
      const ex = fx.rotas[r.id]!.invalido;
      const { resp, corpo } = await chamar(r, ex.entrada);
      expect(resp.status, r.id).toBe(r.binario ? 415 : 400);
      const env = EnvelopeErro.safeParse(corpo);
      expect(env.success, r.id).toBe(true);
      if (env.success) expect(env.data.erro.codigo).toBe(r.binario ? 'TIPO_NAO_SUPORTADO' : 'VALIDACAO');
    }
  });

  it('simula erros declarados: 429 com tentar_em, 503 REAUTENTICACAO_INCOMPLETA, 409 VERSAO_ALTERADA', async () => {
    const porId = (id: string) => ROTAS_M1.find((r) => r.id === id)!;
    const a = await chamar(porId('POST /anuncios/:id/contato'), fx.rotas['POST /anuncios/:id/contato']!.valido.entrada, { 'x-simular-erro': 'LIMITE_ATINGIDO' });
    expect(a.resp.status).toBe(429);
    expect(a.resp.headers.get('retry-after')).toBeTruthy();
    expect(EnvelopeErro.parse(a.corpo).erro.tentar_em).toBeTruthy();
    const b = await chamar(porId('POST /auth/reautenticar'), fx.rotas['POST /auth/reautenticar']!.valido.entrada, { 'x-simular-erro': 'REAUTENTICACAO_INCOMPLETA' });
    expect(b.resp.status).toBe(503);
    expect(EnvelopeErro.parse(b.corpo).erro.codigo).toBe('REAUTENTICACAO_INCOMPLETA');
    const c = await chamar(porId('PATCH /meus-anuncios/:id/preco'), fx.rotas['PATCH /meus-anuncios/:id/preco']!.valido.entrada, { 'x-simular-erro': 'VERSAO_ALTERADA' });
    expect(c.resp.status).toBe(409);
    const d = await chamar(porId('GET /saude'), {}, { 'x-simular-erro': 'LIMITE_ATINGIDO' });
    expect(d.resp.status).toBe(400); // código não declarado na rota
  });

  it('rota inexistente dá 404 no envelope e OPTIONS não libera CORS', async () => {
    const r1 = await fetch(`${url}/api/nao-existe`);
    expect(r1.status).toBe(404);
    EnvelopeErro.parse(await r1.json());
    const r2 = await fetch(`${url}/api/saude`, { method: 'OPTIONS', headers: { origin: 'https://outro.exemplo' } });
    expect(r2.headers.get('access-control-allow-origin')).toBeNull();
    await r2.arrayBuffer();
  });

  it('encerra sem deixar processo nem porta aberta', async () => {
    const saiu = new Promise<number | null>((ok) => filho.once('exit', (c) => ok(c)));
    filho.stdin!.end();
    expect(await saiu).toBe(0);
    await expect(fetch(`${url}/api/saude`, { signal: AbortSignal.timeout(3000) })).rejects.toThrow();
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
