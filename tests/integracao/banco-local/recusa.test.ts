import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { criarClienteLocal, destinoDeTeste } from '../../../scripts/lib/conexao.ts';
import type { Caminhos } from '../../../scripts/lib/caminhos.ts';
import { validarDestino } from '../../../scripts/lib/destino.ts';
import { ErroRecusa, exigirAmbienteSeguro, variaveisProibidas } from '../../../scripts/lib/guarda.ts';
import { SENHA_FALSA, baseFalsa, contarRede, iniciarEspiao, limparBase } from './suporte.ts';
import type { Contadores, Espiao } from './suporte.ts';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(aqui, '..', '..', '..');

let espiao: Espiao;
let base: Caminhos;
let P: number;
let cont: Contadores;

beforeAll(async () => {
  espiao = await iniciarEspiao();
  P = espiao.porta;
  base = baseFalsa(P);
});
afterAll(async () => {
  await espiao.fechar();
  limparBase(base);
});
beforeEach(() => {
  cont = contarRede();
  return () => cont.restaurar();
});

/** Tenta criar o cliente e garante: recusa por ErroRecusa, sem vazar valores e sem rede/DNS. */
function esperarRecusa(opcoes: Parameters<typeof criarClienteLocal>[0], proibidos: string[] = []): string {
  const antes = espiao.conexoes();
  let erro: unknown;
  try {
    criarClienteLocal({ caminhos: base, env: {}, ...opcoes });
  } catch (e) {
    erro = e;
  }
  expect(erro, 'deveria ter recusado').toBeInstanceOf(ErroRecusa);
  const msg = (erro as Error).message;
  for (const p of [SENHA_FALSA, 'evil.example', 'prod.exemplo', ...proibidos]) expect(msg).not.toContain(p);
  expect(cont.rede, 'tentativa de conexão (net)').toBe(0);
  expect(cont.dns, 'tentativa de DNS').toBe(0);
  expect(espiao.conexoes() - antes, 'conexão chegou ao servidor espião').toBe(0);
  return msg;
}

describe('controle positivo: o espião enxerga conexões de verdade', () => {
  it('destino local registrado é aceito e a conexão chega ao espião', async () => {
    const url = `postgres://balcao_admin:${SENHA_FALSA}@127.0.0.1:${P}/balcao_teste_abc123`;
    const cli = criarClienteLocal({ caminhos: base, env: {}, destino: url });
    expect(cont.rede + cont.dns).toBe(0); // criar o cliente não conecta
    await cli.connect().catch(() => {});
    await cli.end().catch(() => {});
    expect(cont.rede).toBeGreaterThan(0);
    expect(cont.dns).toBe(0); // IP literal: nunca resolve DNS
    expect(espiao.conexoes()).toBeGreaterThan(0);
  });

  it('TEST_DATABASE_URL (única URL permitida) é aceita só quando local e válida', () => {
    const url = `postgres://u:p@127.0.0.1:${P}/balcao_teste_abc`;
    expect(destinoDeTeste({ TEST_DATABASE_URL: url })).toBe(url);
    expect(destinoDeTeste({ TEST_DATABASE_URL: '' })).toBeUndefined();
    expect(destinoDeTeste({})).toBeUndefined();
    expect(() => exigirAmbienteSeguro({ TEST_DATABASE_URL: url })).not.toThrow();
  });
});

const NOMES_PROIBIDOS = [
  'DATABASE_URL', 'MIGRACAO_DATABASE_URL', 'BACKUP_DATABASE_URL', 'SUPABASE_SECRET_KEY',
  'PGHOST', 'PGHOSTADDR', 'PGSERVICE', 'PGPASSWORD', 'PGPASSFILE', 'PGUSER', 'PGPORT', 'PGDATABASE', 'PGSSLMODE', 'PGOPTIONS',
  'SUPABASE_URL', 'META_ACCESS_TOKEN', 'META_PAGE_ID',
];
const VARIANTES: [string, (n: string) => string, string][] = [
  ['valor falso', (n) => n, SENHA_FALSA],
  ['valor vazio', (n) => n, ''],
  ['minúsculas', (n) => n.toLowerCase(), SENHA_FALSA],
  ['caixa mista', (n) => n.replace(/(^.|_.)/g, (m) => m.toUpperCase()).replace(/(?<=[A-Z])([A-Z]+)/g, (m) => m.toLowerCase()), ''],
];

describe('variáveis de ambiente proibidas (recusa antes de qualquer conexão)', () => {
  for (const nome of NOMES_PROIBIDOS) {
    for (const [rotulo, transforma, valor] of VARIANTES) {
      it(`${nome} (${rotulo})`, () => {
        const env = { [transforma(nome)]: valor };
        expect(variaveisProibidas(env)).toEqual([nome]);
        const url = `postgres://u:p@127.0.0.1:${P}/balcao_teste_abc`;
        const msg = esperarRecusa({ env, destino: url });
        expect(msg).toContain(nome);
        esperarRecusa({ env }); // também sem destino explícito
      });
    }
  }

  it('o tripé do enunciado com valores falsos definidos pelo próprio teste', () => {
    const env = {
      DATABASE_URL: `postgres://u:${SENHA_FALSA}@prod.exemplo:5432/x`,
      META_ACCESS_TOKEN: SENHA_FALSA,
      META_PAGE_ID: '123',
    };
    const msg = esperarRecusa({ env });
    expect(msg).toContain('DATABASE_URL');
    expect(msg).toContain('META_ACCESS_TOKEN');
    expect(msg).toContain('META_PAGE_ID');
    expect(msg).not.toContain('123');
  });
});

describe('destino que não é o servidor local registrado (URL)', () => {
  const db = 'balcao_teste_abc';
  const u = 'u:p';
  const casos: [string, string][] = [
    ['localhost', `postgres://${u}@localhost:${P}/${db}`],
    ['localhost maiúsculo', `postgres://${u}@LOCALHOST:${P}/${db}`],
    ['::1 não autorizado', `postgres://${u}@[::1]:${P}/${db}`],
    ['IPv6 mapeado', `postgres://${u}@[::ffff:127.0.0.1]:${P}/${db}`],
    ['127.0.0.2', `postgres://${u}@127.0.0.2:${P}/${db}`],
    ['0.0.0.0', `postgres://${u}@0.0.0.0:${P}/${db}`],
    ['127.1 (forma curta)', `postgres://${u}@127.1:${P}/${db}`],
    ['IP em decimal', `postgres://${u}@2130706433:${P}/${db}`],
    ['IP em hexadecimal', `postgres://${u}@0x7f.0.0.1:${P}/${db}`],
    ['host com percent-encoding', `postgres://${u}@127.0.0.%31:${P}/${db}`],
    ['host todo codificado', `postgres://${u}@%31%32%37.0.0.1:${P}/${db}`],
    ['host remoto', `postgres://${u}@evil.example:${P}/${db}`],
    ['host vazio', `postgres://${u}@:${P}/${db}`],
    ['outra porta', `postgres://${u}@127.0.0.1:${P + 1}/${db}`],
    ['porta padrão implícita', `postgres://${u}@127.0.0.1/${db}`],
    ['porta zero', `postgres://${u}@127.0.0.1:0/${db}`],
    ['host= na consulta', `postgres://${u}@127.0.0.1:${P}/${db}?host=evil.example`],
    ['hostaddr= na consulta', `postgres://${u}@127.0.0.1:${P}/${db}?hostaddr=8.8.8.8`],
    ['service= na consulta', `postgres://${u}@127.0.0.1:${P}/${db}?service=prod`],
    ['HOST= em maiúsculas', `postgres://${u}@127.0.0.1:${P}/${db}?HOST=evil.example`],
    ['chave codificada', `postgres://${u}@127.0.0.1:${P}/${db}?%68ost=evil.example`],
    ['port= na consulta', `postgres://${u}@127.0.0.1:${P}/${db}?port=5432`],
    ['sslmode= na consulta', `postgres://${u}@127.0.0.1:${P}/${db}?sslmode=require`],
    ['parâmetro legítimo com outro ilegítimo', `postgres://${u}@127.0.0.1:${P}/${db}?application_name=x&host=evil.example`],
    ['socket Unix via host=', `postgres:///${db}?host=/tmp`],
    ['socket Unix codificado', `postgres://${u}@%2Ftmp/${db}`],
    ['vários hosts', `postgres://${u}@127.0.0.1:${P},evil.example:5432/${db}`],
    ['vários hosts (remoto primeiro)', `postgres://${u}@evil.example:5432,127.0.0.1:${P}/${db}`],
    ['userinfo disfarçando host', `postgres://127.0.0.1:${P}@evil.example:5432/${db}`],
    ['dois arrobas', `postgres://u@evil.example@127.0.0.1:${P}/${db}`],
    ['fragmento com arroba', `postgres://${u}@127.0.0.1:${P}/${db}#@evil.example`],
    ['barra invertida', `postgres://${u}@127.0.0.1:${P}\\@evil.example/${db}`],
    ['quebra de linha', `postgres://${u}@127.0.0.1:${P}/${db}\n?host=evil.example`],
    ['espaço', `postgres://${u}@127.0.0.1:${P}/${db} `],
    ['esquema http', `http://${u}@127.0.0.1:${P}/${db}`],
    ['esquema maiúsculo', `POSTGRES://${u}@127.0.0.1:${P}/${db}`],
    ['esquema desconhecido', `postgres+unix://${u}@127.0.0.1:${P}/${db}`],
    ['sem esquema', `${u}@127.0.0.1:${P}/${db}`],
    ['formato chave=valor', `host=evil.example port=${P} dbname=${db}`],
    ['URL do Supabase (pooler)', `postgresql://postgres.abcd:${SENHA_FALSA}@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`],
    ['URL do Supabase (direta)', `postgresql://postgres:${SENHA_FALSA}@db.abcdefghij.supabase.co:5432/postgres`],
    ['banco postgres', `postgres://${u}@127.0.0.1:${P}/postgres`],
    ['banco de produção', `postgres://${u}@127.0.0.1:${P}/producao`],
    ['sem banco', `postgres://${u}@127.0.0.1:${P}`],
    ['banco sem id', `postgres://${u}@127.0.0.1:${P}/balcao_teste_`],
    ['banco em maiúsculas', `postgres://${u}@127.0.0.1:${P}/BALCAO_TESTE_ABC`],
    ['banco com barra', `postgres://${u}@127.0.0.1:${P}/${db}/outro`],
    ['senha com codificação inválida', `postgres://u:%E0%A4%A@127.0.0.1:${P}/${db}`],
    ['URL vazia', ''],
  ];
  for (const [rotulo, url] of casos) {
    it(rotulo, () => {
      esperarRecusa({ destino: url });
    });
  }
});

describe('destino que não é o servidor local registrado (opções de conexão)', () => {
  const ok = { host: '127.0.0.1', port: P, database: 'balcao_teste_abc' };
  const casos: [string, unknown][] = [
    ['localhost', { ...ok, host: 'localhost' }],
    ['::1', { ...ok, host: '::1' }],
    ['host remoto', { ...ok, host: 'evil.example' }],
    ['host vazio', { ...ok, host: '' }],
    ['socket pelo host', { ...ok, host: '/var/run/postgresql' }],
    ['host em lista', { ...ok, host: ['127.0.0.1', 'evil.example'] }],
    ['sem host', { port: P, database: 'balcao_teste_abc' }],
    ['sem porta', { host: '127.0.0.1', database: 'balcao_teste_abc' }],
    ['outra porta', { ...ok, port: P + 1 }],
    ['porta padrão como texto', { ...ok, port: '5432' }],
    ['porta não numérica', { ...ok, port: `${P}abc` }],
    ['hostaddr', { ...ok, hostaddr: '8.8.8.8' }],
    ['service', { ...ok, service: 'prod' }],
    ['socketPath', { ...ok, socketPath: '/tmp/.s.PGSQL.5432' }],
    ['path', { ...ok, path: '/tmp' }],
    ['connectionString paralela', { ...ok, connectionString: 'postgres://u:p@evil.example:5432/x' }],
    ['função lookup própria', { ...ok, lookup: () => undefined }],
    ['stream próprio', { ...ok, stream: () => undefined }],
    ['ssl com servername', { ...ok, ssl: { servername: 'evil.example' } }],
    ['banco de produção', { ...ok, database: 'producao' }],
    ['sem banco', { host: '127.0.0.1', port: P }],
    ['usuário não textual', { ...ok, user: 42 }],
    ['nulo', null],
    ['lista', [ok]],
    ['número', 42],
  ];
  for (const [rotulo, destino] of casos) {
    it(rotulo, () => {
      esperarRecusa({ destino });
    });
  }
});

describe('validarDestino em separado', () => {
  const local = { host: '127.0.0.1', porta: 5999 };
  it('aceita o destino exato e devolve o host registrado', () => {
    const d = validarDestino('postgres://a:b@127.0.0.1:5999/balcao_teste_x1?application_name=t', local);
    expect(d).toMatchObject({ host: '127.0.0.1', porta: 5999, usuario: 'a', banco: 'balcao_teste_x1', applicationName: 't' });
  });
  it('recusa quando o servidor registrado escuta só em 127.0.0.1 e a URL pede ::1', () => {
    expect(() => validarDestino('postgres://a:b@[::1]:5999/balcao_teste_x1', local)).toThrow(ErroRecusa);
  });
  it('nunca inclui valores na mensagem', () => {
    try {
      validarDestino(`postgres://a:${SENHA_FALSA}@prod.exemplo:5999/x?host=evil.example`, local);
    } catch (e) {
      expect((e as Error).message).not.toMatch(/SEGREDO_FALSO|prod\.exemplo|evil\.example/);
    }
  });
});

describe('scripts da linha de comando recusam antes de qualquer rede', () => {
  const casos: [string, Record<string, string>][] = [
    ['DATABASE_URL com valor falso', { DATABASE_URL: `postgres://u:${SENHA_FALSA}@prod.exemplo:5432/x` }],
    ['DATABASE_URL em minúsculas', { database_url: `postgres://u:${SENHA_FALSA}@prod.exemplo:5432/x` }],
    ['PGHOST vazio', { PGHOST: '' }],
    ['META_ACCESS_TOKEN e META_PAGE_ID falsos', { META_ACCESS_TOKEN: SENHA_FALSA, META_PAGE_ID: '987' }],
  ];
  for (const [rotulo, extra] of casos) {
    it(rotulo, () => {
      const env: Record<string, string> = { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', ...extra };
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(aqui, 'espiao.mjs')).href, path.join(RAIZ, 'scripts', 'pg-iniciar.ts')], {
        env, encoding: 'utf8', cwd: RAIZ, timeout: 30_000,
      });
      expect(r.status).toBe(3);
      expect(r.stderr).toContain('RECUSADO');
      expect(r.stderr).toContain('ESPIAO_TENTATIVAS_REDE=0');
      expect(r.stdout + r.stderr).not.toMatch(/SEGREDO_FALSO|prod\.exemplo|987/);
    });
  }
});
