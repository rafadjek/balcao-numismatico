import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/** 0490: medição de uso de hora em hora, aviso pelo WhatsApp ao admin e lista de espera dos planos. */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const q = async <T extends pg.QueryResultRow = Record<string, any>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows; // eslint-disable-line @typescript-eslint/no-explicit-any
async function rpcS(fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> {
  const r = await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
async function rpcI(fn: string, dados: unknown = {}): Promise<Resp> {
  const r = await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
interface Conta { id: string; hash: string }
async function mkConta(admin = false): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', 'ativa')`, [id, sha(`e-${uniq()}`)]);
  if (admin) await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [id]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', now())`, [hash, id]);
  return { id, hash };
}
async function ligarWhatsapp(conta: string): Promise<string> {
  const h = sha(`n-${uniq()}`);
  await adm.query(`INSERT INTO balcao.wa_contato (numero_hmac, numero_cifra, numero_nonce, chave_versao, conta_id, vinculado_em) VALUES ($1, 'cifra-ficticia', 'nonce-fict', '1', $2, now())`, [h, conta]);
  return h;
}
/** Uma foto "privada" com o tamanho pedido (só a soma de bytes importa para a medição). */
async function foto(dono: string, bytes: number): Promise<void> {
  await adm.query(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', $2, 100, 100, $3)`, [dono, bytes, sha(uniq())]);
}
const GB = 1073741824;
const deNovo = async (): Promise<void> => { await adm.query(`UPDATE balcao.uso_aviso SET medido_em = now() - interval '2 hours'`); };
const avisos = async (): Promise<{ numero_hmac: string; texto: string }[]> =>
  q(`SELECT numero_hmac, texto FROM balcao.wa_envio WHERE tipo = 'aviso' ORDER BY id`);
const faixa = async (r: string): Promise<number> => (await q<{ faixa: number }>(`SELECT faixa FROM balcao.uso_aviso WHERE recurso = $1`, [r]))[0]!.faixa;

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0490');
  const l = await abrirLogins(adm, banco, 'service_role', 1);
  bff = l.clientes;
  fecharBff = l.fechar;
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('0490: medição de uso e aviso ao admin', () => {
  it('mede de hora em hora, enche banco e fotos no /admin e só avisa quando há número de admin ligado', async () => {
    expect((await rpcI('uso_medir', { extra: 1 })).status).toBe(400);
    const r1 = await rpcI('uso_medir');
    expect(r1.status).toBe(200);
    expect(r1.corpo).toEqual({ situacao: 'medido', avisos: 0 });
    expect((await rpcI('uso_medir')).corpo).toEqual({ situacao: 'cedo' });
    const cotas = await q(`SELECT recurso, usado, teto, medido_em FROM balcao.cota WHERE recurso IN ('banco','arquivos') ORDER BY recurso`);
    expect(cotas.map((c) => [c.recurso, Number(c.teto), c.medido_em !== null])).toEqual([['arquivos', GB, true], ['banco', 524288000, true]]);
    expect(Number(cotas[1]!.usado)).toBeGreaterThan(1_000_000);

    // Fotos passam de 50% sem número de admin ligado: nada sai e a faixa não anda.
    const dono = await mkConta();
    await foto(dono.id, Math.ceil(GB * 0.55));
    await deNovo();
    expect((await rpcI('uso_medir')).corpo).toEqual({ situacao: 'medido', avisos: 0 });
    expect(await avisos()).toEqual([]);
    expect(await faixa('arquivos')).toBe(0);

    // Admin liga o WhatsApp (e um não admin também): só o admin recebe.
    const a = await mkConta(true);
    const numero = await ligarWhatsapp(a.id);
    await ligarWhatsapp(dono.id);
    await adm.query(`INSERT INTO balcao.lista_espera (conta_id, vendedor) VALUES ($1, true)`, [dono.id]);
    await deNovo();
    expect((await rpcI('uso_medir')).corpo).toEqual({ situacao: 'medido', avisos: 1 });
    const [av] = await avisos();
    expect(av!.numero_hmac).toBe(numero);
    expect(av!.texto).toMatch(/^Aviso do Balcão/);
    expect(av!.texto).toContain('• Fotos: 55% do 1 GB grátis');
    expect(av!.texto).toContain('Lista de espera dos planos: 1 pessoa.');
    expect(av!.texto).toContain('Nada para fazer agora');
    expect(av!.texto).toContain('{site}/admin');
    expect(av!.texto).not.toMatch(/@|\d{8,}/);
    expect(await faixa('arquivos')).toBe(50);

    // Mesma faixa: não repete.
    await deNovo();
    expect((await rpcI('uso_medir')).corpo.avisos).toBe(0);

    // Sobe para 90% em menos de 20 h: espera (a faixa não anda); depois das 20 h, avisa com o pedido de decisão.
    await foto(dono.id, Math.ceil(GB * 0.37));
    await deNovo();
    expect((await rpcI('uso_medir')).corpo.avisos).toBe(0);
    expect(await faixa('arquivos')).toBe(50);
    await adm.query(`UPDATE balcao.wa_envio SET criado_em = now() - interval '21 hours' WHERE tipo = 'aviso'`);
    await deNovo();
    expect((await rpcI('uso_medir')).corpo.avisos).toBe(1);
    const ultimo = (await avisos()).at(-1)!;
    expect(ultimo.texto).toContain('• Fotos: 92% do 1 GB grátis');
    expect(ultimo.texto).toContain('passou de 90%');
    expect(await faixa('arquivos')).toBe(90);
    // A trava de 95% da 0160 continua desligada a 92%.
    expect((await q(`SELECT interno.cota_bloqueia() AS b`))[0]!.b).toBe(false);

    // Desce: silencioso, e a faixa volta (pode avisar de novo se subir).
    await adm.query(`DELETE FROM balcao.foto WHERE dono_id = $1`, [dono.id]);
    await deNovo();
    expect((await rpcI('uso_medir')).corpo.avisos).toBe(0);
    expect(await faixa('arquivos')).toBe(0);

    // IA a 60% do teto do dia não avisa (só 90%).
    expect((await q(`SELECT interno.uso_faixa('ia', 60) AS f, interno.uso_faixa('ia', 91) AS g, interno.uso_faixa('contas', 71) AS h`))[0])
      .toEqual({ f: 0, g: 90, h: 70 });

    // Admin que sai do robô (SAIR) não recebe mais.
    await adm.query(`UPDATE balcao.wa_contato SET sair_em = now() WHERE numero_hmac = $1`, [numero]);
    expect(await q(`SELECT * FROM interno.uso_numeros_admin()`)).toEqual([]);
  });
});

describe('0490: lista de espera dos planos', () => {
  it('marca, desmarca, conta no admin, exporta e some na anonimização', async () => {
    await adm.query(`DELETE FROM balcao.lista_espera`);   // a do teste anterior
    const c = await mkConta();
    const outro = await mkConta();
    const a = await mkConta(true);
    expect((await rpcS('lista_espera_ler', null)).status).toBe(401);
    expect((await rpcS('lista_espera_ler', c.hash)).corpo).toEqual({ vendedor: false, radar: false, desde: null });
    expect((await rpcS('lista_espera_marcar', c.hash, { vendedor: true })).status).toBe(400);
    expect((await rpcS('lista_espera_marcar', c.hash, { vendedor: 'sim', radar: false })).status).toBe(400);
    expect((await rpcS('lista_espera_marcar', c.hash, { vendedor: true, radar: false, email: 'x' })).status).toBe(400);

    const r = await rpcS('lista_espera_marcar', c.hash, { vendedor: true, radar: true });
    expect(r.status).toBe(200);
    expect(r.corpo).toMatchObject({ vendedor: true, radar: true });
    expect(typeof r.corpo.desde).toBe('string');
    await rpcS('lista_espera_marcar', outro.hash, { vendedor: false, radar: true });

    expect((await rpcS('admin_planos', c.hash)).status).toBe(403);
    const p = await rpcS('admin_planos', a.hash);
    expect(p.status).toBe(200);
    expect(p.corpo.lista).toEqual({ total: 2, vendedor: 1, radar: 2 });
    expect(p.corpo.uso.map((u: { recurso: string }) => u.recurso)).toEqual(['arquivos', 'banco', 'robo', 'ia', 'contas']);
    expect(typeof p.corpo.aviso_whatsapp).toBe('boolean');
    expect(JSON.stringify(p.corpo)).not.toContain(c.id);

    const exp = (await q(`SELECT interno.exportacao_montar($1) AS e`, [c.id]))[0]!.e;
    expect(exp.lista_espera).toMatchObject({ vendedor: true, radar: true });
    expect((await q(`SELECT interno.exportacao_montar($1) AS e`, [a.id]))[0]!.e.lista_espera).toBeNull();

    // Os dois desmarcados = sai da lista.
    expect((await rpcS('lista_espera_marcar', outro.hash, { vendedor: false, radar: false })).corpo).toEqual({ vendedor: false, radar: false, desde: null });
    expect(await q(`SELECT 1 FROM balcao.lista_espera WHERE conta_id = $1`, [outro.id])).toHaveLength(0);

    await adm.query(`UPDATE balcao.conta SET estado = 'excluindo', nome = NULL, uf = NULL, cidade = NULL WHERE id = $1`, [c.id]);
    expect(await q(`SELECT 1 FROM balcao.lista_espera WHERE conta_id = $1`, [c.id])).toHaveLength(0);
  });
});
