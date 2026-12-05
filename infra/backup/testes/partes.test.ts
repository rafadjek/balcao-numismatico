/** Partes do backup sem banco: prazos (30/14/7/1), segredos fora do ambiente, URL do banco, fonte do BFF, cifra e pacote. */
import { describe, expect, it } from 'vitest';
import { chaveTemporaria, cifrar, cifrarConferido, decifrar } from '../cifra.ts';
import { DestinoPasta, enviarConferido, exigirNome } from '../destino.ts';
import { ErroBackup, normalizarEsquema } from '../dump.ts';
import { criarFonteBff, origemBff } from '../fonte.ts';
import { conferirConjunto, json, lerManifesto, nomeDatado } from '../manifesto.ts';
import { desempacotar, empacotar } from '../pacote.ts';
import { alertaPrazo, avaliarPrazos, jobFalha } from '../prazos.ts';
import { conexaoDaUrl, tirarSegredos } from '../segredos.ts';
import { mensagemAssinada } from '../../../apps/bff/src/interno.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIA = 86_400_000;
const agora = new Date('2026-12-01T12:00:00Z');
const em = (dias: number) => new Date(agora.getTime() + dias * DIA);

describe('prazos das credenciais (plano 12.7)', () => {
  it('régua 30/14/7/1, vencido e sem data; o job falha a partir de 14 dias', () => {
    expect(alertaPrazo(null, agora)).toBe('sem_dado');
    expect(alertaPrazo(em(-0.01), agora)).toBe('vencido');
    expect(alertaPrazo(em(0.5), agora)).toBe('1');
    expect(alertaPrazo(em(1.5), agora)).toBe('7');
    expect(alertaPrazo(em(7), agora)).toBe('7');
    expect(alertaPrazo(em(7.01), agora)).toBe('14');
    expect(alertaPrazo(em(14), agora)).toBe('14');
    expect(alertaPrazo(em(14.01), agora)).toBe('30');
    expect(alertaPrazo(em(30.01), agora)).toBe('ok');
    expect(['ok', '30'].map((a) => jobFalha(a as never))).toEqual([false, false]);
    expect(['14', '7', '1', 'vencido', 'sem_dado'].every((a) => jobFalha(a as never))).toBe(true);
    expect(avaliarPrazos({ oauth_drive: em(60), disparo: em(20) }, agora).falhou).toBe(false);
    expect(avaliarPrazos({ oauth_drive: em(60), disparo: em(13) }, agora).falhou).toBe(true);
    expect(avaliarPrazos({ oauth_drive: null, disparo: em(200) }, agora).linhas.join('\n')).toContain('SEM DATA');
  });
});

describe('segredos do executor', () => {
  it('lê os segredos uma vez e tira do ambiente, junto com PG* da imagem do runner; outras variáveis ficam', () => {
    const env: NodeJS.ProcessEnv = { BACKUP_HMAC: 'x'.repeat(40), BFF_URL: 'https://a.test', PGPASSWORD: 'root', PGUSER: 'postgres', pgdata: 'C:\\x', PATH: 'p', CI: 'true' };
    const s = tirarSegredos(env);
    expect(s).toEqual({ BACKUP_HMAC: 'x'.repeat(40), BFF_URL: 'https://a.test' });
    expect(Object.keys(env).sort()).toEqual(['CI', 'PATH']);
  });
  it('URL do banco: só remota, com TLS pela raiz informada; usuário do pooler mantém a ref', () => {
    const c = conexaoDaUrl('postgresql://balcao_backup.abcdefghijklmnopqrst:senha-ficticia-123@aws-0-sa-east-1.pooler.supabase.com:5432/postgres', '/tmp/ca.pem');
    expect(c).toMatchObject({ usuario: 'balcao_backup.abcdefghijklmnopqrst', host: 'aws-0-sa-east-1.pooler.supabase.com', porta: 5432, banco: 'postgres', raizCa: '/tmp/ca.pem' });
    expect(() => conexaoDaUrl('postgresql://u:senha-ficticia-123@127.0.0.1:5432/postgres', 'x')).toThrow(ErroBackup);
    expect(() => conexaoDaUrl('postgresql://u:senha-ficticia-123@h.test:5432/postgres?sslmode=disable', 'x')).toThrow(ErroBackup);
    expect(() => conexaoDaUrl('postgresql://u:curta@h.test:5432/postgres', 'x')).toThrow(ErroBackup);
  });
});

describe('fonte do BFF', () => {
  it('origem só https (http só em 127.0.0.1), sem caminho nem credencial', () => {
    expect(origemBff('https://balcao.exemplo.test').origin).toBe('https://balcao.exemplo.test');
    expect(origemBff('http://127.0.0.1:8787/').origin).toBe('http://127.0.0.1:8787');
    for (const u of ['http://balcao.test', 'https://u:p@balcao.test', 'https://balcao.test/api', 'https://balcao.test/?x=1', 'ftp://x']) expect(() => origemBff(u)).toThrow(ErroBackup);
  });
  it('assina no formato do plano 10 com a chave do backup e confere a resposta pelo contrato', async () => {
    const chave = 'chave-de-teste-backup-0123456789abcdef0123';
    let recebido: { caminho: string; cab: Headers; corpo: string } | undefined;
    const fake: typeof fetch = async (url, init) => {
      recebido = { caminho: new URL(String(url)).pathname, cab: new Headers(init?.headers), corpo: String(init?.body) };
      return new Response(JSON.stringify({ execucao_id: crypto.randomUUID(), modo: 'diario', plano: [] }), { status: 200 });
    };
    const f = criarFonteBff({ url: 'https://balcao.exemplo.test', chave, fetch: fake, agora: () => agora.getTime() });
    await f.iniciar('diario');
    const h = recebido?.cab as Headers;
    const msg = mensagemAssinada('1', 'POST', '/api/interno/backup/iniciar', h.get('x-balcao-horario') as string, h.get('x-balcao-nonce') as string,
      crypto.createHash('sha256').update(recebido?.corpo as string).digest('hex'));
    expect(h.get('x-balcao-assinatura')).toBe(crypto.createHmac('sha256', chave).update(msg).digest('base64url'));
    const ruim = criarFonteBff({ url: 'https://balcao.exemplo.test', chave, fetch: async () => new Response(JSON.stringify({ x: 1 }), { status: 200 }) });
    await expect(ruim.iniciar('diario')).rejects.toMatchObject({ codigo: 'BFF_RESPOSTA_INVALIDA' });
    const erro = criarFonteBff({ url: 'https://balcao.exemplo.test', chave, fetch: async () => new Response(JSON.stringify({ codigo: 'CONFLITO' }), { status: 409 }) });
    await expect(erro.iniciar('diario')).rejects.toMatchObject({ codigo: 'CONFLITO' });
  });
  it('foto só é baixada da mesma origem e do caminho /midia/<id>/1600', async () => {
    const f = criarFonteBff({ url: 'https://balcao.exemplo.test', chave: 'k'.repeat(40), fetch: async () => new Response(new Uint8Array([1, 2]), { status: 200 }) });
    const id = crypto.randomUUID();
    expect(await f.baixar(`https://balcao.exemplo.test/midia/${id}/1600?e=1&a=b&k=b`)).toEqual(new Uint8Array([1, 2]));
    await expect(f.baixar(`https://outro.test/midia/${id}/1600`)).rejects.toMatchObject({ codigo: 'URL_FORA_DA_ORIGEM' });
    await expect(f.baixar(`https://balcao.exemplo.test/api/conta`)).rejects.toMatchObject({ codigo: 'URL_FORA_DA_ORIGEM' });
  });
});

describe('cifra, pacote e destino', () => {
  it('cifra para a pública + temporária; só a privada certa decifra; destinatário inválido é recusado', async () => {
    const longa = await chaveTemporaria();
    const temp = await chaveTemporaria();
    const outra = await chaveTemporaria();
    const dados = crypto.randomBytes(5000);
    const { cifrado } = await cifrarConferido(dados, longa.destinatario, temp);
    expect(await decifrar(cifrado, longa.identidade)).toEqual(new Uint8Array(dados));
    await expect(decifrar(cifrado, outra.identidade)).rejects.toThrow();
    await expect(cifrar(dados, ['age1naoeumachave'])).rejects.toThrow();
  });
  it('pacote guarda o retrato junto do dump', () => {
    const p = empacotar(new Uint8Array([9, 8, 7]), { conta: { n: 2, h: 'abc' } });
    expect(desempacotar(p)).toEqual({ dump: new Uint8Array([9, 8, 7]), retrato: { conta: { n: 2, h: 'abc' } } });
    expect(() => desempacotar(new Uint8Array([1, 2, 3]))).toThrow();
  });
  it('destino: nome fora do padrão recusado; envio só vale com o hash do destino igual', async () => {
    for (const n of ['../x', 'a/b', '.oculto', 'dump-..age', 'x']) expect(() => exigirNome(n)).toThrow();
    const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-dest-'));
    try {
      const d = new DestinoPasta(pasta);
      expect(await enviarConferido(d, 'dump-2026-12-01-aaaaaaaa.age', new Uint8Array([1]))).toMatch(/^[0-9a-f]{64}$/);
      const mentiroso = Object.assign(Object.create(d) as DestinoPasta, { hash: async () => 'f'.repeat(64) });
      await expect(enviarConferido(mentiroso, 'dump-2026-12-02-aaaaaaaa.age', new Uint8Array([1]))).rejects.toThrow();
    } finally {
      fs.rmSync(pasta, { recursive: true, force: true });
    }
  });
  it('manifesto: total diferente da lista, nome repetido ou final que não confere = inválido', () => {
    const f = (c: string) => ({ nome: `foto-${c.repeat(64)}.age`, sha256: 'a'.repeat(64), tamanho: 1 });
    const base = { versao: 1, tipo: 'retencao', dia: '2026-12-01', execucao: 'abcdef12', gerado_em: agora.toISOString(), dump: null, mapa: { nome: nomeDatado('mapa', '2026-12-01', 'abcdef12'), sha256: 'b'.repeat(64), tamanho: 1 } };
    expect(lerManifesto(json({ ...base, total_banco: 1, fotos: [f('1')] }))).not.toBeNull();
    expect(lerManifesto(json({ ...base, total_banco: 2, fotos: [f('1')] }))).toBeNull();
    expect(lerManifesto(json({ ...base, total_banco: 2, fotos: [f('1'), f('1')] }))).toBeNull();
    const bm = json({ ...base, total_banco: 1, fotos: [f('1')] });
    const final = json({ versao: 1, tipo: 'final', dia: '2026-12-01', execucao: 'abcdef12', gerado_em: agora.toISOString(), manifesto: { nome: nomeDatado('manifesto', '2026-12-01', 'abcdef12'), sha256: 'c'.repeat(64) } });
    expect(conferirConjunto('2026-12-01', 'abcdef12', bm, final, []).estado).toBe('corrompido');
    expect(conferirConjunto('2026-12-01', 'abcdef12', bm, null, []).estado).toBe('incompleto');
  });
});

describe('esquema do dump x esquema das migrações', () => {
  it('só o dono do schema balcao (quem migra) é neutralizado; qualquer outro dono continua diferente', () => {
    const supabase = 'SET x = 1;\n-- comentário\nALTER SCHEMA balcao OWNER TO postgres;\nALTER TABLE balcao.conta OWNER TO balcao_app;\n';
    const local = 'ALTER SCHEMA balcao OWNER TO balcao_migrador;\r\nALTER TABLE balcao.conta OWNER TO balcao_app;\r\n';
    expect(normalizarEsquema(supabase)).toEqual(normalizarEsquema(local));
    expect(normalizarEsquema('ALTER SCHEMA balcao OWNER TO anon;')).not.toEqual(normalizarEsquema('ALTER SCHEMA balcao OWNER TO postgres;'));
    expect(normalizarEsquema('ALTER TABLE balcao.conta OWNER TO postgres;')).not.toEqual(normalizarEsquema('ALTER TABLE balcao.conta OWNER TO balcao_migrador;'));
  });
});
