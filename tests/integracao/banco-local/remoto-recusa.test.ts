/**
 * Modo remoto do db:migrar e do db:inventario (plano 14), testado só com servidor simulado e senha fictícia: nada aqui toca banco
 * remoto. Garante: parâmetros conferidos ANTES da senha; senha recusada por parâmetro, arquivo, variável e pipe; host/ref/commit/
 * backup errados recusados; a senha não aparece em nenhuma saída, nem quando a conexão falha.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ErroRecusa } from '../../../scripts/lib/guarda.ts';
import {
  clienteRemoto, codigoSeguro, conferirRemoto, exigirBackupTestado, lerEsperado, lerParametrosRemotos, lerSenhaOculta,
  type OpcoesConferencia, type ParametrosRemotos,
} from '../../../scripts/lib/remoto.ts';
import { SENHA_FALSA, contarRede, iniciarEspiao } from './suporte.ts';
import type { Contadores, Espiao } from './suporte.ts';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(aqui, '..', '..', '..');
const REF = 'abcdefghijklmnopqrst';
const HOST = `db.${REF}.supabase.co`;
const BASE = ['--host', HOST, '--porta', '5432', '--banco', 'postgres', '--usuario', 'balcao_migrador', '--ref', REF, '--confirmar', REF, '--ca', 'D:/Temp/nao-existe.pem'];
const ID = 'legado-20261201T030000Z-0123abcd';
const CERT = '-----BEGIN CERTIFICATE-----\nMIIBfalso\n-----END CERTIFICATE-----\n';

let espiao: Espiao;
let cont: Contadores;
let tmp: string;
let ca: string;
beforeAll(async () => {
  espiao = await iniciarEspiao();
  tmp = fs.mkdtempSync(path.join('D:/Temp', 'balcao-remoto-'));
  ca = path.join(tmp, 'raiz.pem');
  fs.writeFileSync(ca, CERT);
});
afterAll(async () => {
  await espiao.fechar();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  cont = contarRede();
  return () => cont.restaurar();
});

function recusa(f: () => unknown): string {
  let erro: unknown;
  try {
    f();
  } catch (e) {
    erro = e;
  }
  expect(erro, 'deveria ter recusado').toBeInstanceOf(ErroRecusa);
  const msg = (erro as Error).message;
  expect(msg).not.toContain(SENHA_FALSA);
  return msg;
}

describe('parâmetros do modo remoto', () => {
  it('aceita conexão direta (db.<ref>.supabase.co:5432) e pooler com usuário <papel>.<ref>', () => {
    expect(lerParametrosRemotos([...BASE, '--backup', ID])).toMatchObject({ host: HOST, porta: 5432, ref: REF, backup: ID });
    expect(lerParametrosRemotos(['--host', 'aws-0-sa-east-1.pooler.supabase.com', '--porta=6543', '--banco', 'postgres', '--usuario', `balcao_migrador.${REF}`, '--ref', REF, '--confirmar', REF, '--ca', 'x']).usuario)
      .toBe(`balcao_migrador.${REF}`);
  });
  it.each([
    ['senha por parâmetro', [...BASE, '--senha', SENHA_FALSA]],
    ['senha com =', [...BASE, `--password=${SENHA_FALSA}`]],
    ['senha por arquivo', [...BASE, '--senha-arquivo', 'D:/Temp/senha.txt']],
    ['pwd', [...BASE, '--pwd', SENHA_FALSA]],
    ['URL de conexão', [...BASE, '--url', `postgresql://u:${SENHA_FALSA}@${HOST}/postgres`]],
    ['opção repetida', [...BASE, '--porta', '5432']],
    ['sem valor', [...BASE, '--backup']],
    ['confirmar diferente', BASE.map((x, i) => (BASE[i - 1] === '--confirmar' ? 'zzzzzzzzzzzzzzzzzzzz' : x))],
    ['host de outra ref', BASE.map((x) => (x === HOST ? 'db.zzzzzzzzzzzzzzzzzzzz.supabase.co' : x))],
    ['host qualquer', BASE.map((x) => (x === HOST ? 'evil.example' : x))],
    ['porta trocada', BASE.map((x) => (x === '5432' ? '6543' : x))],
    ['pooler sem a ref no usuário', ['--host', 'aws-0-sa-east-1.pooler.supabase.com', '--porta', '6543', '--banco', 'postgres', '--usuario', 'balcao_migrador', '--ref', REF, '--confirmar', REF, '--ca', 'x']],
    ['backup fora do formato', [...BASE, '--backup', '../../x']],
    ['falta --ca', BASE.slice(0, -2)],
  ])('recusa: %s', (_r, args) => {
    const msg = recusa(() => lerParametrosRemotos(args));
    expect(msg).not.toContain('evil.example');
    expect(cont.rede + cont.dns).toBe(0);
  });
});

describe('conferências antes da senha (sem rede, sem DNS)', () => {
  const esperado = { ref: REF, host: HOST };
  const limpo = () => ({ limpo: true, head: 'a'.repeat(40) });
  const tty = { entrada: true, saida: true };
  const params = (): ParametrosRemotos => lerParametrosRemotos([...BASE.slice(0, -1), ca, '--backup', ID]);
  const opc = (o: Partial<OpcoesConferencia> = {}): OpcoesConferencia => ({ env: {}, esperado, git: limpo, tty, exigirBackup: true, dirBackups: tmp, ...o });
  function gravarBackup(sha?: string): void {
    const dados = crypto.randomBytes(64);
    fs.writeFileSync(path.join(tmp, `${ID}.age`), dados);
    fs.writeFileSync(path.join(tmp, `${ID}.restauracao.json`), JSON.stringify({ id: ID, ok: true, sha256: sha ?? crypto.createHash('sha256').update(dados).digest('hex') }));
  }

  it('na ordem: variável de banco, terminal, projeto registrado, ref/host, Git, backup e certificado', () => {
    gravarBackup();
    expect(recusa(() => conferirRemoto(params(), opc({ env: { PGPASSWORD: SENHA_FALSA } })))).toMatch(/RECUSADO/);
    expect(recusa(() => conferirRemoto(params(), opc({ env: { SUPABASE_DB_PASSWORD: SENHA_FALSA } })))).toMatch(/RECUSADO/);
    expect(recusa(() => conferirRemoto(params(), opc({ tty: { entrada: false, saida: true } })))).toMatch(/terminal interativo/);
    expect(recusa(() => conferirRemoto(params(), opc({ tty: { entrada: true, saida: false } })))).toMatch(/terminal interativo/);
    expect(recusa(() => conferirRemoto(params(), opc({ esperado: { ref: null, host: null } })))).toMatch(/nenhum projeto remoto/);
    expect(recusa(() => conferirRemoto(params(), opc({ esperado: { ref: 'zzzzzzzzzzzzzzzzzzzz', host: HOST } })))).toMatch(/diferentes/);
    expect(recusa(() => conferirRemoto(params(), opc({ esperado: { ref: REF, host: 'db.outro.supabase.co' } })))).toMatch(/diferentes/);
    expect(recusa(() => conferirRemoto(params(), opc({ git: () => ({ limpo: false, head: 'a'.repeat(40) }) })))).toMatch(/Git/);
    expect(recusa(() => conferirRemoto(params(), opc({ git: () => ({ limpo: true, head: 'x' }) })))).toMatch(/commit/);
    expect(recusa(() => conferirRemoto({ ...params(), backup: undefined }, opc()))).toMatch(/--backup/);
    expect(recusa(() => conferirRemoto(params(), opc({ dirBackups: path.join(tmp, 'vazio') })))).toMatch(/não existe/);
    gravarBackup('f'.repeat(64));
    expect(recusa(() => conferirRemoto(params(), opc()))).toMatch(/não confere/);
    gravarBackup();
    const semCa = { ...params(), ca: path.join(tmp, 'nao-existe.pem') };
    expect(recusa(() => conferirRemoto(semCa, opc()))).toMatch(/ilegível/);
    fs.writeFileSync(path.join(tmp, 'falso.pem'), SENHA_FALSA);
    expect(recusa(() => conferirRemoto({ ...params(), ca: path.join(tmp, 'falso.pem') }, opc()))).toMatch(/não é um certificado/);
    const ok = conferirRemoto(params(), opc());
    expect(ok.commit).toBe('a'.repeat(40));
    expect(conferirRemoto(params(), opc({ exigirBackup: false, dirBackups: path.join(tmp, 'vazio') })).ca).toBe(CERT); // inventário: só leitura, sem backup
    expect(cont.rede + cont.dns).toBe(0);
    expect(espiao.conexoes()).toBe(0);
  });
  it('registro do backup ilegível ou de outro id = recusa', () => {
    gravarBackup();
    fs.writeFileSync(path.join(tmp, `${ID}.restauracao.json`), '{x');
    recusa(() => exigirBackupTestado(ID, tmp));
    fs.writeFileSync(path.join(tmp, `${ID}.restauracao.json`), JSON.stringify({ id: 'outro', ok: true, sha256: 'a'.repeat(64) }));
    recusa(() => exigirBackupTestado(ID, tmp));
  });
  it('o projeto registrado no repositório ainda é nulo (só o L9 preenche): o modo remoto recusa hoje', () => {
    expect(lerEsperado()).toEqual({ ref: null, host: null });
  });
  it('falha de conexão: só o código, sem senha, host ou texto do driver', async () => {
    gravarBackup();
    const r = conferirRemoto(params(), opc());
    const c = clienteRemoto({ ...r, p: { ...r.p, host: '127.0.0.1', porta: espiao.porta } }, SENHA_FALSA, 'balcao_migrador');
    cont.restaurar();
    const e = await c.connect().then(() => null, (x: unknown) => x);
    await c.end().catch(() => {});
    expect(e).not.toBeNull();
    const codigo = codigoSeguro(e);
    expect(codigo).toMatch(/^[0-9A-Z_]{4,20}$/);
    expect(codigo).not.toContain(SENHA_FALSA);
    expect(codigoSeguro(new Error(SENHA_FALSA))).toBe('FALHA');
    expect(codigoSeguro({ code: `x ${SENHA_FALSA}` })).toBe('FALHA');
    const falso = { ...r, marca: Symbol('outra') };
    recusa(() => clienteRemoto(falso, SENHA_FALSA, 'x'));
  });
});

/** Terminal falso: guarda o que foi escrito e deixa "digitar". */
function terminal(isTTY = true) {
  const ev = new EventEmitter();
  const raw: boolean[] = [];
  let escrito = '';
  const entrada = Object.assign(ev, {
    isTTY,
    setRawMode: (b: boolean) => raw.push(b),
    resume: () => undefined,
    pause: () => undefined,
  });
  const saida = { write: (s: string) => { escrito += s; } };
  return { entrada, saida, digitar: (s: string) => ev.emit('data', Buffer.from(s)), escrito: () => escrito, raw };
}

describe('senha digitada sem eco', () => {
  it('modo raw, nada do que foi digitado aparece; Backspace apaga; volta ao modo normal', async () => {
    const t = terminal();
    const p = lerSenhaOculta(t.entrada, t.saida, 'Senha: ');
    t.digitar(`${SENHA_FALSA}X`);
    t.digitar('\u007f');
    t.digitar('\r');
    expect(await p).toBe(SENHA_FALSA);
    expect(t.escrito()).toBe('Senha: \n');
    expect(t.raw).toEqual([true, false]);
    expect(t.entrada.listenerCount('data')).toBe(0);
  });
  it('recusa: entrada que não é terminal (pipe), curta, longa demais e Ctrl+C', async () => {
    await expect(lerSenhaOculta(terminal(false).entrada, terminal().saida)).rejects.toBeInstanceOf(ErroRecusa);
    for (const [txt, motivo] of [['curta\r', /curta/], [`${'x'.repeat(300)}\r`, /longa/], [`${SENHA_FALSA}\u0003`, /cancelado/]] as const) {
      const t = terminal();
      const p = lerSenhaOculta(t.entrada, t.saida, 'Senha: ');
      t.digitar(txt);
      await expect(p).rejects.toThrow(motivo);
      expect(t.escrito()).toBe('Senha: \n');
      expect(t.raw.at(-1)).toBe(false);
    }
  });
});

describe('processo de verdade: db:migrar --remoto e db:inventario --remoto recusam sem pedir senha e sem rede', () => {
  const rodar = (script: string, args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath,
    ['--import', pathToFileURL(path.join(aqui, 'espiao.mjs')).href, path.join(RAIZ, 'scripts', script), '--remoto', ...args], {
      env: { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', PATH: process.env.PATH ?? '', ...extra },
      input: `${SENHA_FALSA}\n`, encoding: 'utf8', cwd: RAIZ, timeout: 60_000,
    });
  for (const script of ['migrar.ts', 'inventario.ts']) {
    it.each([
      ['senha no pipe (stdin não é terminal)', [...BASE, '--backup', ID], {}],
      ['senha por parâmetro', [...BASE, '--senha', SENHA_FALSA], {}],
      ['senha em arquivo', [...BASE, '--arquivo-senha', 'D:/Temp/s.txt'], {}],
      ['senha em variável PG', BASE, { PGPASSWORD: SENHA_FALSA }],
      ['URL em variável', BASE, { DATABASE_URL: `postgresql://u:${SENHA_FALSA}@${HOST}/postgres` }],
      ['host de outro projeto', BASE.map((x) => (x === HOST ? 'evil.example' : x)), {}],
    ])(`${script}: %s`, (_r, args, extra) => {
      const r = rodar(script, args as string[], extra as Record<string, string>);
      expect(r.status).toBe(3);
      expect(r.stderr).toContain('ESPIAO_TENTATIVAS_REDE=0');
      expect(r.stdout + r.stderr).not.toContain(SENHA_FALSA);
      expect(r.stdout + r.stderr).not.toMatch(/evil\.example|Senha do papel/);
    });
  }
});
