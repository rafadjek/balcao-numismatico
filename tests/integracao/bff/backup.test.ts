/**
 * L7: backup de ponta a ponta, só local. BFF real (rotas internas assinadas), banco real, pg_dump de verdade como balcao_backup
 * (senha de teste, só neste cluster local), restauração conferida num banco NOVO, cifra age, destino = pasta em D:\Temp e relógio
 * simulado na limpeza. Nenhuma chamada sai de 127.0.0.1: o fetch da fonte só aceita a instância local do BFF.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assinarChamada } from '../../../apps/agendador/src/assinatura.ts';
import { chaveTemporaria, decifrar } from '../../../infra/backup/cifra.ts';
import { DestinoPasta } from '../../../infra/backup/destino.ts';
import { aplicarDiario, lerDiario } from '../../../infra/backup/diario.ts';
import { adminLocal, restaurarEmBancoNovo } from '../../../infra/backup/banco-local.ts';
import { clientePg, retratoEDump, type ConexaoPg } from '../../../infra/backup/dump.ts';
import { executarCompleto, executarDiario, executarLimpeza, executarModos, type DepsCompleto } from '../../../infra/backup/executar.ts';
import { criarFonteBff } from '../../../infra/backup/fonte.ts';
import { lerManifesto } from '../../../infra/backup/manifesto.ts';
import { desempacotar } from '../../../infra/backup/pacote.ts';
import { removerBanco } from '../../../scripts/migrar-ambiente.ts';
import { ORIGEM, criarConta, entrar, montarAmbiente, novoIp, type Ambiente, type Bff } from './ambiente.ts';

const BACKUP_HMAC = 'chave-de-teste-backup-0123456789abcdef01234';
const BACKUP_NOMES_HMAC = 'chave-de-teste-nomes-0123456789abcdef012345';
const SENHA_BACKUP = `teste-backup-${crypto.randomBytes(8).toString('hex')}`;
const DIA = 86_400_000;

let a: Ambiente; let A: Bff; let semBackup: Bff;
let pasta: string;
let relogio = Date.now();
const agora = (): Date => new Date(relogio);
let destino: DestinoPasta;
let longa: Awaited<ReturnType<typeof chaveTemporaria>>;
const chamadas: string[] = [];
const restaurados: string[] = [];
let fotos: string[] = [];
let dono: { id: string; cookie: string; csrf: string };

/** fetch da fonte: a origem pública (ORIGEM) vira a instância local; qualquer outro destino falha o teste. */
const fetchLocal: typeof fetch = async (url, init) => {
  const u = String(url);
  chamadas.push(u);
  if (!u.startsWith(ORIGEM)) throw new Error(`chamada fora do BFF local: ${u}`);
  const h = new Headers(init?.headers);
  h.set('x-ip-teste', novoIp());
  return fetch(u.replace(ORIGEM, A.url), { ...init, headers: h });
};
const fonte = () => criarFonteBff({ url: ORIGEM, chave: BACKUP_HMAC, fetch: fetchLocal });
const conexaoBackup = (): ConexaoPg => ({ ...adminLocal(a.banco), usuario: 'balcao_backup', senha: SENHA_BACKUP });
const logs: Array<[string, boolean, string | undefined]> = [];
const deps = (): DepsCompleto => ({
  fonte: fonte(), destino, publica: longa.destinatario, agora, log: (e, ok, d) => logs.push([e, ok, d]),
  dump: () => retratoEDump(conexaoBackup()),
  verificarRestauracao: async (dump, retrato) => { await restaurarEmBancoNovo(dump, retrato, { manter: false }); },
  fotosAtivas: async () => (await a.q<{ id: string }>(`SELECT id::text FROM balcao.foto WHERE estado IN ('privada','vinculada') ORDER BY id`)).map((x) => x.id),
});
const arquivos = (): string[] => fs.readdirSync(pasta).sort();
const doTipo = (t: string): string[] => arquivos().filter((n) => n.startsWith(`${t}-`));

async function foto(): Promise<string> {
  const hd = new Headers({ origin: ORIGEM, 'content-type': 'image/jpeg', 'x-ip-teste': novoIp(), cookie: dono.cookie, 'x-csrf': dono.csrf });
  const r = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: hd, body: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(32)]) });
  const t = await r.text();
  expect(r.status, t).toBe(201);
  return (JSON.parse(t) as { id: string }).id;
}
async function interno(bff: Bff, caminho: string, corpo: unknown, chave = BACKUP_HMAC, cab?: Record<string, string>) {
  const txt = JSON.stringify(corpo);
  const c = cab ?? (await assinarChamada({ chave, metodo: 'POST', caminho, corpo: txt, agora: Date.now() }));
  const r = await fetch(`${bff.url}${caminho}`, { method: 'POST', headers: { ...c, 'content-type': 'application/json', 'x-ip-teste': novoIp() }, body: txt });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

beforeAll(async () => {
  a = await montarAmbiente();
  A = await a.criarBff({ env: { BACKUP_HMAC, BACKUP_NOMES_HMAC } });
  semBackup = await a.criarBff();
  // senha de teste do papel de backup, só neste cluster local (volta a NULL no fim)
  await a.adm.query(`ALTER ROLE balcao_backup PASSWORD '${SENHA_BACKUP}'`);
  pasta = fs.mkdtempSync(path.join('D:/Temp', 'balcao-destino-'));
  destino = new DestinoPasta(pasta, agora);
  longa = await chaveTemporaria();
  const c = await criarConta(a, A, 'Dona Ficticia');
  const e = await entrar(A, c.email, c.senha);
  dono = { id: c.id, cookie: e.cookie, csrf: e.csrf };
  fotos = [await foto(), await foto()];
}, 240_000);
afterAll(async () => {
  await a?.adm.query('ALTER ROLE balcao_backup PASSWORD NULL').catch(() => {});
  for (const b of restaurados) await removerBanco(b).catch(() => {});
  if (pasta) fs.rmSync(pasta, { recursive: true, force: true });
  await a?.encerrar();
});

describe('rotas internas do backup', () => {
  it('sem assinatura, com a chave de outro job ou repetida: recusadas; sem as chaves de backup configuradas: indisponível', async () => {
    const caminho = '/api/interno/backup/iniciar';
    expect((await interno(A, caminho, { modo: 'limpeza' }, BACKUP_HMAC, {})).status).toBe(401);
    expect((await interno(A, caminho, { modo: 'limpeza' }, a.env.TICK_HMAC as string)).status).toBe(401);
    const txt = JSON.stringify({ modo: 'tudo' });
    const cab = await assinarChamada({ chave: BACKUP_HMAC, metodo: 'POST', caminho, corpo: txt, agora: Date.now() });
    expect((await interno(A, caminho, { modo: 'tudo' }, BACKUP_HMAC, cab)).status).toBe(400);
    expect((await interno(A, caminho, { modo: 'tudo' }, BACKUP_HMAC, cab)).status).toBe(401); // mesmo nonce
    expect((await interno(semBackup, caminho, { modo: 'limpeza' })).status).toBe(503);
    expect(await a.q(`SELECT 1 FROM balcao.backup_execucao`)).toEqual([]);
  });
});

describe('ciclo completo (diário + completo + limpeza) só local', () => {
  it('envia diário, dump conferido e fotos; tudo cifrado e conferido; o banco marca exportado e a saúde mostra ok', async () => {
    const excluida = crypto.randomUUID();
    await a.adm.query(`INSERT INTO balcao.supressao (tipo, referencia, efeito, em) VALUES ('exclusao', $1, 'executada', now() - interval '2 days')`, [excluida]);
    const r = await executarModos(['diario', 'completo', 'limpeza'], deps());
    expect(r, JSON.stringify(logs)).toEqual({ diario: { ok: true, linhas: 1 }, completo: { ok: true, dump: true, fotos: 2 }, limpeza: { ok: true, apagados: 0, alertas: [] } });
    expect(doTipo('diario')).toHaveLength(1);
    expect(doTipo('dump')).toHaveLength(1);
    expect(doTipo('foto')).toHaveLength(2);
    expect(doTipo('manifesto')).toHaveLength(1);
    expect(doTipo('final')).toHaveLength(1);
    // nenhum id do banco nos nomes; nada em texto claro (exceto manifesto e final, que só têm nomes e hashes)
    for (const n of arquivos()) for (const f of [...fotos, excluida, dono.id]) expect(n).not.toContain(f);
    const man = lerManifesto(new Uint8Array(fs.readFileSync(path.join(pasta, doTipo('manifesto')[0] as string))));
    expect(man?.fotos).toHaveLength(2);
    expect(JSON.stringify(man)).not.toMatch(new RegExp([...fotos, dono.id].join('|')));
    expect(await a.q(`SELECT 1 FROM balcao.supressao WHERE exportado_em IS NULL`)).toEqual([]);
    expect((await a.q<{ modo: string; estado: string }>(`SELECT modo, estado FROM balcao.backup_execucao ORDER BY modo`)).map((x) => `${x.modo}:${x.estado}`))
      .toEqual(['completo:ok', 'diario:ok', 'limpeza:ok']);
    // nada saiu do BFF local
    expect(chamadas.every((u) => u.startsWith(`${ORIGEM}/`))).toBe(true);
    expect(chamadas.filter((u) => u.includes('/midia/'))).toHaveLength(2);
    // o link de backup (k=b) só vale com execução completa em andamento: agora, 404; e numa instância sem as chaves, 404
    const link = chamadas.find((u) => u.includes('/midia/')) as string;
    expect((await fetch(link.replace(ORIGEM, A.url), { headers: { 'x-ip-teste': novoIp() } })).status).toBe(404);
    expect((await fetch(link.replace(ORIGEM, semBackup.url), { headers: { 'x-ip-teste': novoIp() } })).status).toBe(404);
  }, 240_000);

  it('o dump restaura num banco novo com as mesmas contagens; o diário mais recente reaplica o que foi apagado depois do dump', async () => {
    const pacote = desempacotar(await decifrar(new Uint8Array(fs.readFileSync(path.join(pasta, doTipo('dump')[0] as string))), longa.identidade));
    // depois do dump: a pessoa apaga uma foto e revoga o contato; o diário de hoje leva isso
    relogio += 60_000;
    await a.adm.query(`UPDATE balcao.foto SET estado = 'apagar' WHERE id = $1`, [fotos[1]]);
    await a.adm.query(`INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('foto', $1, 'apagar')`, [fotos[1]]);
    const diariosAntes = new Set(doTipo('diario'));
    const d2 = await executarDiario(deps());
    const n37 = Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.supressao WHERE em >= now() - interval '37 days'`))[0]?.n);
    expect(d2).toEqual({ ok: true, linhas: n37 }); // o diário leva os 37 dias inteiros, não só o que é novo
    const nomeDiario = doTipo('diario').find((n) => !diariosAntes.has(n)) as string;
    const diario = lerDiario(await decifrar(new Uint8Array(fs.readFileSync(path.join(pasta, nomeDiario))), longa.identidade));
    const { banco } = await restaurarEmBancoNovo(pacote.dump, pacote.retrato, { manter: true });
    restaurados.push(banco);
    const c = clientePg(adminLocal(banco));
    await c.connect();
    try {
      expect((await c.query(`SELECT estado FROM balcao.foto WHERE id = $1`, [fotos[1]])).rows[0]?.estado).toBe('privada'); // como no dump
      const r = await aplicarDiario(c, diario.linhas);
      expect(r).toMatchObject({ fotos_reapagadas: 1 });
      expect((await c.query(`SELECT estado FROM balcao.foto WHERE id = $1`, [fotos[1]])).rows[0]?.estado).toBe('apagar');
      expect((await c.query(`SELECT restaurado FROM balcao.operacao`)).rows[0]?.restaurado).toBe(true);
      expect(Number((await c.query(`SELECT count(*) AS n FROM balcao.sessao`)).rows[0]?.n)).toBe(0);
    } finally {
      await c.end();
    }
  }, 240_000);

  it('segundo completo reaproveita as fotos já no destino; limpeza com relógio +40 dias apaga o velho e guarda o último conjunto válido', async () => {
    const fotosAntes = doTipo('foto');
    const midiaAntes = chamadas.filter((u) => u.includes('/midia/')).length;
    const r = await executarCompleto(deps());
    expect(r, JSON.stringify(logs.slice(-5))).toMatchObject({ ok: true, fotos: 1 });
    expect(chamadas.filter((u) => u.includes('/midia/')).length).toBe(midiaAntes); // nada baixado de novo
    expect(doTipo('foto')).toEqual(fotosAntes); // a apagada continua até a limpeza decidir
    expect(doTipo('dump')).toHaveLength(2);
    relogio += 40 * DIA;
    // sem manifesto válido nas últimas 48 h: nenhuma foto sai (avisa e não conclui); o velho sai, mas o último conjunto válido fica
    const fotosAntes2 = doTipo('foto');
    const l1 = await executarLimpeza(deps());
    expect(l1).toMatchObject({ ok: false, alertas: ['FOTOS_SEM_MANIFESTO_RECENTE'] });
    expect(doTipo('foto')).toEqual(fotosAntes2);
    // dump e mapa saem com 29 dias mesmo sem dump novo (retenção de dado pessoal); manifesto + final (sem dado pessoal) e o último diário ficam
    expect([doTipo('dump').length, doTipo('mapa').length, doTipo('manifesto').length, doTipo('final').length, doTipo('diario').length]).toEqual([0, 0, 1, 1, 1]);
    await a.adm.query(`UPDATE balcao.backup_execucao SET iniciada_em = iniciada_em - interval '3 hours' WHERE estado = 'andamento'`); // abandonada
    // com o completo de hoje, a limpeza tira o velho e guarda o último conjunto válido
    expect(await executarCompleto(deps())).toMatchObject({ ok: true, fotos: 1 });
    const l = await executarLimpeza(deps());
    expect(l, JSON.stringify(logs.slice(-4))).toMatchObject({ ok: true, alertas: [] });
    expect(doTipo('dump')).toHaveLength(1);
    expect(doTipo('manifesto')).toHaveLength(1);
    expect(doTipo('final')).toHaveLength(1);
    expect(doTipo('mapa')).toHaveLength(1);
    expect(doTipo('diario')).toHaveLength(1); // o mais recente fica, mesmo com mais de 37 dias
    expect(doTipo('foto')).toHaveLength(1);   // a apagada saiu: não está no manifesto guardado
  }, 240_000);
});

describe('papel de backup', () => {
  it('lê o schema balcao com RLS ligada, mas não escreve nem lê outro schema', async () => {
    const c = new pg.Client({ host: '127.0.0.1', port: conexaoBackup().porta, user: 'balcao_backup', password: SENHA_BACKUP, database: a.banco });
    c.on('error', () => {});
    await c.connect();
    try {
      expect(Number((await c.query('SELECT count(*) AS n FROM balcao.foto')).rows[0]?.n)).toBeGreaterThan(0);
      await expect(c.query(`UPDATE balcao.operacao SET restaurado = false`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`SELECT 1 FROM interno.historico_migracao`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`SELECT api.backup_iniciar('{}'::jsonb, '{}'::jsonb)`)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
  });
});
