import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as auth from '../../simuladores/auth/servidor.ts';
import * as storage from '../../simuladores/storage/servidor.ts';
import * as processador from '../../simuladores/processador/servidor.ts';
import * as relogio from '../../simuladores/relogio/servidor.ts';

const SIM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'simuladores');

const portaFechada = (porta: number) =>
  new Promise<boolean>((ok) => {
    const s = net.connect(porta, '127.0.0.1');
    s.once('connect', () => {
      s.destroy();
      ok(false);
    });
    s.once('error', () => ok(true));
  });
const pidVivo = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const post = (url: string, corpo: unknown, cab: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...cab }, body: JSON.stringify(corpo) });

describe('simuladores em processo: sobem, respondem e param', () => {
  it('auth: login, logout, convite, caixa de e-mail e falha simulada', async () => {
    const s = await auth.iniciarSimulador();
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const ruim = await post(`${s.url}/token`, { email: 'ana@exemplo.invalid', password: 'errada' });
    expect(ruim.status).toBe(400);
    const ok = await post(`${s.url}/token`, { email: 'ana@exemplo.invalid', password: auth.USUARIOS_FICTICIOS['ana@exemplo.invalid'].senha });
    const j = (await ok.json()) as { access_token: string; user: { id: string } };
    expect(j.user.id).toBe(auth.USUARIOS_FICTICIOS['ana@exemplo.invalid'].id);
    expect((await fetch(`${s.url}/logout`, { method: 'POST', headers: { authorization: `Bearer ${j.access_token}` } })).status).toBe(204);
    expect((await fetch(`${s.url}/logout`, { method: 'POST', headers: { authorization: `Bearer ${j.access_token}` } })).status).toBe(401);
    expect((await post(`${s.url}/invite`, { email: 'nova@exemplo.invalid' })).status).toBe(200);
    expect((await post(`${s.url}/invite`, { email: 'real@gmail.com' })).status).toBe(422);
    const { caixa } = (await (await fetch(`${s.url}/__caixa`)).json()) as { caixa: { para: string; link: string }[] };
    expect(caixa).toHaveLength(1);
    expect((await post(`${s.url}/token`, {}, { 'x-simular-falha': '503' })).status).toBe(503);
    expect(s.estado()).toMatchObject({ token: 2, logout: 2, invite: 2 });
    await s.encerrar();
    expect(await portaFechada(s.porta)).toBe(true);
  });

  it('storage: não sobrescreve, falha parcial grava e responde 500, apaga', async () => {
    const s = await storage.iniciarSimulador();
    const put = (k: string, cab: Record<string, string> = {}) => fetch(`${s.url}/objeto/fotos/${k}`, { method: 'PUT', headers: cab, body: 'bytes-ficticios' });
    expect((await put('a/1600.webp')).status).toBe(201);
    expect((await put('a/1600.webp')).status).toBe(409);
    expect((await put('b/1600.webp', { 'x-simular-falha-parcial': '1' })).status).toBe(500);
    expect(s.objetos()).toEqual(['a/1600.webp', 'b/1600.webp']);
    expect(await (await fetch(`${s.url}/objeto/fotos/a/1600.webp`)).text()).toBe('bytes-ficticios');
    expect((await fetch(`${s.url}/objeto/fotos/b/1600.webp`, { method: 'DELETE' })).status).toBe(204);
    expect((await fetch(`${s.url}/objeto/fotos/../x`)).status).toBe(404);
    await s.encerrar();
    expect(await portaFechada(s.porta)).toBe(true);
  });

  it('processador: aceita JPEG e PNG, recusa WebP (prova R1) e HTML e simula indisponibilidade', async () => {
    const s = await processador.iniciarSimulador();
    const enviar = (b: Buffer, cab: Record<string, string> = {}) => fetch(`${s.url}/processar-foto`, { method: 'POST', headers: cab, body: new Uint8Array(b) });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4)]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)]);
    expect((await enviar(webp)).status).toBe(422);
    for (const [b, t] of [[jpeg, 'jpeg'], [png, 'png']] as const) {
      const r = await enviar(b);
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ tipo: t, largura: 1600, tamanho_480: 35000 });
    }
    expect((await enviar(Buffer.from('<svg></svg>'))).status).toBe(422);
    expect((await enviar(jpeg, { 'x-simular-falha': '503' })).status).toBe(503);
    await s.encerrar();
    expect(await portaFechada(s.porta)).toBe(true);
  });

  it('relógio: fixa, avança e reinicia; nunca anda sozinho', async () => {
    const s = await relogio.iniciarSimulador();
    const a = (await (await fetch(`${s.url}/agora`)).json()) as { agora_ms: number; iso: string };
    expect(a.iso).toBe(relogio.INICIO_PADRAO);
    await new Promise((r) => setTimeout(r, 30));
    expect(((await (await fetch(`${s.url}/agora`)).json()) as { agora_ms: number }).agora_ms).toBe(a.agora_ms);
    expect(((await (await post(`${s.url}/avancar`, { ms: 61_000 })).json()) as { agora_ms: number }).agora_ms).toBe(a.agora_ms + 61_000);
    expect((await post(`${s.url}/fixar`, { iso: '2027-01-01T00:00:00.000Z' })).status).toBe(200);
    expect(s.relogio.agora()).toBe(Date.parse('2027-01-01T00:00:00.000Z'));
    expect((await post(`${s.url}/fixar`, { iso: 'lixo' })).status).toBe(400);
    expect((await post(`${s.url}/avancar`, { ms: 'x' })).status).toBe(400);
    expect(((await (await post(`${s.url}/reiniciar`, {})).json()) as { iso: string }).iso).toBe(relogio.INICIO_PADRAO);
    await s.encerrar();
    expect(await portaFechada(s.porta)).toBe(true);
  });
});

describe('simuladores como programa: sobem, respondem e saem ao fechar o stdin, sem processo sobrando', () => {
  for (const nome of ['auth', 'storage', 'processador', 'relogio']) {
    it(nome, async () => {
      const filho = spawn(process.execPath, [path.join(SIM, nome, 'servidor.ts'), '--encerrar-ao-fechar-stdin', '--vida-max-s', '60'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const saiu = new Promise<number | null>((ok) => filho.once('exit', (c) => ok(c)));
      try {
        const linha = await new Promise<string>((ok, falha) => {
          let buf = '';
          const t = setTimeout(() => falha(new Error('sem resposta de início')), 20_000);
          filho.stdout.on('data', (d: Buffer) => {
            buf += d.toString();
            if (buf.includes('\n')) {
              clearTimeout(t);
              ok(buf.split('\n')[0] as string);
            }
          });
          filho.once('error', falha);
        });
        const info = JSON.parse(linha) as { simulador: string; escutando: string; pid: number };
        expect(info.simulador).toBe(nome);
        expect(info.escutando).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        expect(info.pid).toBe(filho.pid);
        const r = await fetch(`${info.escutando}/${nome === 'relogio' ? 'agora' : '__nao_existe'}`);
        expect(r.status).toBe(nome === 'relogio' ? 200 : 404);
        filho.stdin.end();
        expect(await Promise.race([saiu, new Promise<string>((ok) => setTimeout(() => ok('timeout'), 15_000))])).toBe(0);
        expect(pidVivo(info.pid)).toBe(false);
        expect(await portaFechada(Number(new URL(info.escutando).port))).toBe(true);
      } finally {
        if (filho.exitCode === null) filho.kill();
      }
    });
  }
});
