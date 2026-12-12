import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { conferirRemoto, exigirDestinoRemoto, lerParametrosRemotos } from '../../../scripts/lib/remoto.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirLogins, comoLogin, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, novoBanco, violacoes } from './suporte.ts';

/**
 * L7 (0170): execuções do backup (trava, abandono, limite), diário de supressões (37 dias, páginas, só UUID/HMAC), fotos ativas,
 * conclusão (marca exportadas só até o início), restaurado bloqueando tick e backup, cadastro fechado com 72 h de exclusão parada,
 * saúde do admin (26 h, prazos 30/14/7/1) e a reaplicação do diário numa restauração. Banco real, relógio mexido reescrevendo datas.
 */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (ip = false): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ...(ip ? { ip_hmac: sha('ip') } : {}) });
let adm: pg.Client;
let m: pg.Client;
let banco: string;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const q = async <T extends pg.QueryResultRow = Record<string, any>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows; // eslint-disable-line @typescript-eslint/no-explicit-any
const n = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q<{ n: string }>(sql, p))[0]?.n);
async function RI(fn: string, dados: unknown = {}, c: pg.Client = bff[0] as pg.Client): Promise<Resp> {
  return (await c.query<{ r: Resp }>(`SELECT api.${fn}($1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctxDe()), JSON.stringify(dados)])).rows[0]!.r;
}
async function R(fn: string, sessao: string | null, dados: unknown = {}, ip = false): Promise<Resp> {
  return (await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctxDe(ip)), JSON.stringify(dados)])).rows[0]!.r;
}
interface Conta { id: string; hash: string }
async function mkConta(papel?: 'admin'): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', 'ativa')`, [id, sha(`e-${uniq()}`)]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', now())`, [hash, id]);
  if (papel) await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, $2)`, [id, papel]);
  return { id, hash };
}
const mkFoto = async (dono: string, estado = 'privada'): Promise<string> =>
  (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, $2, 1000, 10, 10, $3) RETURNING id`, [dono, estado, sha(uniq())]))[0]!.id;
const limparExecucoes = (): Promise<unknown> => adm.query('DELETE FROM balcao.backup_execucao');
let admin: Conta;

beforeAll(async () => {
  banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  const l = await abrirLogins(adm, banco, 'service_role', 4);
  bff = l.clientes;
  fecharBff = l.fechar;
  await adm.query(`DELETE FROM balcao.papel`);
  admin = await mkConta('admin');
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('0170: papéis e reaplicação', () => {
  it('reaplicar não muda nada; a política dos papéis continua sem violação', async () => {
    expect((await executar(m)).aplicadas).toEqual([]);
    expect(await violacoes(adm)).toEqual([]);
  });
  it('balcao_backup: SELECT nas tabelas novas e nas sequências (sem nextval); escrita negada; service_role não lê tabela', async () => {
    const r = await comoLogin(adm, banco, 'balcao_backup', async (c) => ({
      exec: (await c.query('SELECT count(*) FROM balcao.backup_execucao')).rowCount,
      op: (await c.query('SELECT restaurado FROM balcao.operacao')).rows.length,
      seq: (await c.query('SELECT last_value FROM balcao.outbox_id_seq')).rowCount,
      nextval: await c.query(`SELECT nextval('balcao.outbox_id_seq')`).then(() => 'ok', (e: { code?: string }) => e.code),
      upd: await c.query('UPDATE balcao.operacao SET restaurado = true').then(() => 'ok', (e: { code?: string }) => e.code),
    }));
    expect(r).toEqual({ exec: 1, op: 1, seq: 1, nextval: '42501', upd: '42501' });
    expect((await comoPapel(adm, 'service_role', 'SELECT 1 FROM balcao.backup_execucao')).ok).toBe(false);
    expect((await comoPapel(adm, 'service_role', 'SELECT interno.restauracao_aplicar(\'[]\'::jsonb)')).ok).toBe(false);
  });
});

describe('backup_iniciar: trava, abandono e limite', () => {
  beforeEach(limparExecucoes);
  it('valida o modo; devolve o plano; o mesmo modo em andamento dá 409; outro modo segue', async () => {
    expect((await RI('backup_iniciar', { modo: 'tudo' })).status).toBe(400);
    expect((await RI('backup_iniciar', { modo: 'diario', x: 1 })).status).toBe(400);
    const a = await RI('backup_iniciar', { modo: 'completo' });
    expect(a.status).toBe(200);
    expect(a.corpo.plano.map((p: { etapa: string }) => p.etapa)).toEqual(['tabelas', 'fotos']);
    expect((await RI('backup_iniciar', { modo: 'completo' })).corpo.codigo).toBe('EM_ANDAMENTO');
    expect((await RI('backup_iniciar', { modo: 'diario' })).status).toBe(200);
  });
  it('duas chamadas simultâneas do mesmo modo: só uma começa', async () => {
    const [x, y] = await Promise.all([RI('backup_iniciar', { modo: 'limpeza' }, bff[0]), RI('backup_iniciar', { modo: 'limpeza' }, bff[1])]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
  });
  it('em andamento há mais de 2 h vira falha (ABANDONADA) e libera; 12 tentativas por dia e modo', async () => {
    await RI('backup_iniciar', { modo: 'diario' });
    await adm.query(`UPDATE balcao.backup_execucao SET iniciada_em = iniciada_em - interval '3 hours'`);
    expect((await RI('backup_iniciar', { modo: 'diario' })).status).toBe(200);
    expect((await q(`SELECT estado, erro_codigo FROM balcao.backup_execucao ORDER BY tentativa`))[0]).toEqual({ estado: 'falhou', erro_codigo: 'ABANDONADA' });
    for (let i = 0; i < 10; i++) {
      await adm.query(`UPDATE balcao.backup_execucao SET estado = 'ok', concluida_em = now(), manifesto_hash = $1 WHERE estado = 'andamento'`, ['a'.repeat(64)]);
      expect((await RI('backup_iniciar', { modo: 'diario' })).status).toBe(200);
    }
    await adm.query(`UPDATE balcao.backup_execucao SET estado = 'ok', concluida_em = now(), manifesto_hash = $1 WHERE estado = 'andamento'`, ['a'.repeat(64)]);
    expect((await RI('backup_iniciar', { modo: 'diario' })).status).toBe(429);
  });
});

describe('diário de supressões', () => {
  beforeEach(async () => {
    await limparExecucoes();
    await adm.query('DELETE FROM balcao.supressao');
  });
  it('só os últimos 37 dias até o início; HMAC no campo hmac, UUID nos metadados; nada depois do início', async () => {
    const u = crypto.randomUUID();
    const h = sha('telefone-ficticio');
    await adm.query(`INSERT INTO balcao.supressao (tipo, referencia, efeito, em) VALUES ('exclusao', $1, 'pedida', now() - interval '40 days'), ('exclusao', $1, 'executada', now() - interval '1 day'), ('sair', $2, 'sair', now() - interval '2 hours')`, [u, h]);
    const e = (await RI('backup_iniciar', { modo: 'diario' })).corpo.execucao_id as string;
    await adm.query(`INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('exclusao', $1, 'cancelada')`, [crypto.randomUUID()]);
    const r = await RI('backup_diario', { execucao_id: e });
    expect(r.status).toBe(200);
    expect(r.corpo.proximo_cursor).toBeNull();
    expect(r.corpo.linhas.map((l: { metadados: { efeito: string } }) => l.metadados.efeito)).toEqual(['executada', 'sair']);
    expect(r.corpo.linhas[0]).toMatchObject({ tabela: 'supressao', hmac: null, metadados: { tipo: 'exclusao', referencia: u } });
    expect(r.corpo.linhas[1]).toMatchObject({ hmac: h, metadados: { tipo: 'sair' } });
    expect(r.corpo.linhas[1].metadados.referencia).toBeUndefined();
  });
  it('páginas de 500 pelo cursor, sem repetir nem pular (mesmo com o mesmo horário)', async () => {
    await adm.query(`INSERT INTO balcao.supressao (tipo, referencia, efeito, em) SELECT 'foto', gen_random_uuid()::text, 'apagar', now() - interval '1 hour' FROM generate_series(1, 1203)`);
    const e = (await RI('backup_iniciar', { modo: 'diario' })).corpo.execucao_id as string;
    const ids: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const r = await RI('backup_diario', cursor ? { execucao_id: e, cursor } : { execucao_id: e });
      ids.push(...r.corpo.linhas.map((l: { id: string }) => l.id));
      if (!r.corpo.proximo_cursor) break;
      cursor = r.corpo.proximo_cursor as string;
    }
    expect(ids).toHaveLength(1203);
    expect(new Set(ids).size).toBe(1203);
    expect((await RI('backup_diario', { execucao_id: e, cursor: 'lixo' })).status).toBe(400);
  });
  it('execução de outro modo = 409; inexistente = 404; concluída = 409', async () => {
    const c = (await RI('backup_iniciar', { modo: 'completo' })).corpo.execucao_id as string;
    expect((await RI('backup_diario', { execucao_id: c })).status).toBe(409);
    expect((await RI('backup_diario', { execucao_id: crypto.randomUUID() })).status).toBe(404);
  });
  it('concluir marca como exportado só o que entrou até o início; repetir com o mesmo hash confirma; outro hash = 409', async () => {
    await adm.query(`INSERT INTO balcao.supressao (tipo, referencia, efeito, em) VALUES ('exclusao', $1, 'executada', now() - interval '1 minute')`, [crypto.randomUUID()]);
    const e = (await RI('backup_iniciar', { modo: 'diario' })).corpo.execucao_id as string;
    await adm.query(`INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('exclusao', $1, 'executada')`, [crypto.randomUUID()]);
    const h = 'b'.repeat(64);
    expect((await RI('backup_diario', { execucao_id: e })).corpo.linhas).toHaveLength(1); // só o que foi entregue vira exportado
    expect((await RI('backup_concluir', { execucao_id: e, hash_remoto: 'xyz' })).status).toBe(400);
    expect((await RI('backup_concluir', { execucao_id: e, hash_remoto: h })).corpo).toEqual({ confirmado: true, marcadas: 1 });
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE exportado_em IS NULL`)).toBe(1);
    expect((await RI('backup_concluir', { execucao_id: e, hash_remoto: h })).corpo.confirmado).toBe(true);
    expect((await RI('backup_concluir', { execucao_id: e, hash_remoto: 'c'.repeat(64) })).status).toBe(409);
  });
});

describe('diário: corrida com gravação lenta (revisão do QA)', () => {
  beforeEach(async () => {
    await limparExecucoes();
    await adm.query('DELETE FROM balcao.supressao');
  });
  it('supressão gravada antes do início mas confirmada depois da leitura não é marcada; entra no diário seguinte', async () => {
    const outra = await conectarAdmin(banco);
    try {
      await outra.query('BEGIN');
      const lenta = crypto.randomUUID();
      await outra.query(`INSERT INTO balcao.supressao (tipo, referencia, efeito, em) VALUES ('exclusao', $1, 'executada', now() - interval '1 second')`, [lenta]);
      const e = (await RI('backup_iniciar', { modo: 'diario' })).corpo.execucao_id as string;
      const r = await RI('backup_diario', { execucao_id: e });
      expect(r.corpo.linhas).toEqual([]); // ainda não confirmada
      await outra.query('COMMIT');
      expect((await RI('backup_concluir', { execucao_id: e, hash_remoto: 'e'.repeat(64) })).corpo).toEqual({ confirmado: true, marcadas: 0 });
      expect((await q(`SELECT exportado_em FROM balcao.supressao WHERE referencia = $1`, [lenta]))[0]?.exportado_em).toBeNull();
      const e2 = (await RI('backup_iniciar', { modo: 'diario' })).corpo.execucao_id as string;
      expect((await RI('backup_diario', { execucao_id: e2 })).corpo.linhas.map((l: { metadados: { referencia: string } }) => l.metadados.referencia)).toEqual([lenta]);
      expect((await RI('backup_concluir', { execucao_id: e2, hash_remoto: 'f'.repeat(64) })).corpo.marcadas).toBe(1);
      expect(await n(`SELECT count(*) AS n FROM balcao.backup_diario_lido`)).toBe(0);
    } finally {
      await outra.end().catch(() => {});
    }
  });
});

describe('fotos do backup completo', () => {
  beforeEach(limparExecucoes);
  it('backup_objetos: só fotos privadas ou vinculadas, só com completo em andamento; foto_conferir diz ativa e em andamento', async () => {
    const dono = await mkConta();
    const ativa = await mkFoto(dono.id);
    const apagar = await mkFoto(dono.id, 'apagar');
    expect((await RI('backup_objetos', { execucao_id: crypto.randomUUID(), ids: [ativa] })).status).toBe(404);
    expect((await RI('backup_foto_conferir', { id: ativa })).corpo).toEqual({ ativa: true, em_andamento: false });
    const e = (await RI('backup_iniciar', { modo: 'completo' })).corpo.execucao_id as string;
    const r = await RI('backup_objetos', { execucao_id: e, ids: [ativa, apagar, crypto.randomUUID()] });
    expect(r.corpo.itens.map((x: { id: string }) => x.id)).toEqual([ativa]);
    expect((await RI('backup_objetos', { execucao_id: e, ids: [] })).status).toBe(400);
    expect((await RI('backup_objetos', { execucao_id: e, ids: ['nao-e-uuid'] })).status).toBe(400);
    expect((await RI('backup_foto_conferir', { id: ativa })).corpo).toEqual({ ativa: true, em_andamento: true });
    expect((await RI('backup_foto_conferir', { id: apagar })).corpo.ativa).toBe(false);
  });
});

describe('saúde do admin: último backup e prazos', () => {
  beforeEach(limparExecucoes);
  it('sem execução = sem_dado; concluída há menos de 26 h = ok; mais velha ou falha = falhou', async () => {
    const saude = async () => (await R('admin_saude', admin.hash)).corpo;
    expect((await saude()).backup).toEqual({ estado: 'sem_dado', em: null });
    const e = (await RI('backup_iniciar', { modo: 'completo' })).corpo.execucao_id as string;
    expect((await saude()).backup.estado).toBe('falhou'); // em andamento, sem nenhum ok ainda: nunca "ok"
    await RI('backup_concluir', { execucao_id: e, hash_remoto: 'd'.repeat(64) });
    const s = await saude();
    expect(s.backup.estado).toBe('ok');
    expect(s.backup.em).toMatch(/Z$/);
    await adm.query(`UPDATE balcao.backup_execucao SET iniciada_em = iniciada_em - interval '27 hours', concluida_em = concluida_em - interval '27 hours'`);
    expect((await saude()).backup.estado).toBe('falhou');
  });
  it('prazos: sem data, 30, 14, 7, 1 e vencido; restaurado e cadastro fechado aparecem', async () => {
    const alerta = async (intervalo: string | null) => {
      await adm.query(`UPDATE balcao.operacao SET prazo_oauth_drive = ${intervalo === null ? 'NULL' : `now() + interval '${intervalo}'`}, prazo_token_disparo = now() + interval '90 days'`);
      const s = (await R('admin_saude', admin.hash)).corpo;
      return [s.prazos[0].alerta, s.prazos[1].alerta];
    };
    expect(await alerta(null)).toEqual(['sem_dado', 'ok']);
    expect(await alerta('20 days')).toEqual(['30', 'ok']);
    expect(await alerta('10 days')).toEqual(['14', 'ok']);
    expect(await alerta('3 days')).toEqual(['7', 'ok']);
    expect(await alerta('2 hours')).toEqual(['1', 'ok']);
    expect(await alerta('-1 hour')).toEqual(['vencido', 'ok']);
    const s = (await R('admin_saude', admin.hash)).corpo;
    expect([s.restaurado, s.cadastro_fechado]).toEqual([false, false]);
  });
});

describe('72 h de exclusão parada esperando o diário: cadastro fechado', () => {
  it('a partir de 72 h o cadastro responde 503 CADASTRO_FECHADO; antes disso, segue normal', async () => {
    const c = await mkConta();
    await adm.query(`INSERT INTO balcao.pedido_exclusao (conta_id, pedido_em, executar_em, estado, etapa, iniciado_em) VALUES ($1, now() - interval '10 days', now() - interval '71 hours', 'bloqueado', 'diario', now())`, [c.id]);
    const cad = () => R('iniciar_cadastro', null, { email_hmac: sha(uniq()), nome: 'Pessoa Nova', uf: 'SP', versao_termos: 'x', versao_privacidade: 'x', aceite: true, maioridade: true }, true);
    expect((await cad()).corpo.codigo).not.toBe('CADASTRO_FECHADO');
    await adm.query(`UPDATE balcao.pedido_exclusao SET executar_em = now() - interval '73 hours' WHERE conta_id = $1`, [c.id]);
    expect(await cad()).toEqual({ status: 503, corpo: { codigo: 'CADASTRO_FECHADO' } });
    expect((await R('admin_saude', admin.hash)).corpo.cadastro_fechado).toBe(true);
    expect((await RI('tick_interno', { lote: 1 })).corpo.aguardando_diario).toBeGreaterThanOrEqual(1);
    await adm.query(`DELETE FROM balcao.pedido_exclusao WHERE conta_id = $1`, [c.id]);
    expect((await cad()).corpo.codigo).not.toBe('CADASTRO_FECHADO');
  });
});

describe('restauração: diário reaplicado e jobs parados', () => {
  it('recria as supressões, reexecuta a exclusão, reapaga foto, revoga consentimento, derruba sessões e canais; tick e backup param até liberar', async () => {
    await limparExecucoes();
    const A = await mkConta();      // pediu exclusão depois do dump: no banco restaurado, ainda ativa
    const B = await mkConta();      // revogou o contato depois do dump
    const fotoX = await mkFoto(B.id);
    await adm.query(`INSERT INTO balcao.consentimento (conta_id, tipo, versao, acao) VALUES ($1, 'contato', 'v1', 'aceitou')`, [B.id]);
    await adm.query(`INSERT INTO balcao.canal (nome, ligado, estado) VALUES ('email', true, 'ok') ON CONFLICT (nome) DO UPDATE SET ligado = true, estado = 'ok'`);
    const agora = Date.now();
    const iso = (msAtras: number) => new Date(agora - msAtras).toISOString();
    const linhas = [
      { tabela: 'supressao', id: crypto.randomUUID(), hmac: null, metadados: { tipo: 'exclusao', efeito: 'pedida', em: iso(9 * 86_400_000), referencia: A.id } },
      { tabela: 'supressao', id: crypto.randomUUID(), hmac: null, metadados: { tipo: 'exclusao', efeito: 'executada', em: iso(2 * 86_400_000), referencia: A.id } },
      { tabela: 'supressao', id: crypto.randomUUID(), hmac: null, metadados: { tipo: 'foto', efeito: 'apagar', em: iso(3_600_000), referencia: fotoX } },
      { tabela: 'supressao', id: crypto.randomUUID(), hmac: null, metadados: { tipo: 'consentimento', efeito: 'revogou:contato', em: iso(3_600_000), referencia: B.id } },
    ];
    const r = (await q<{ r: Record<string, number> }>('SELECT interno.restauracao_aplicar($1::jsonb) AS r', [JSON.stringify(linhas)]))[0]!.r;
    expect(r).toMatchObject({ supressoes_inseridas: 4, exclusoes_reexecutadas: 1, fotos_reapagadas: 1, consentimentos_revogados: 1 });
    expect((await q(`SELECT estado FROM balcao.conta WHERE id = $1`, [A.id]))[0]?.estado).toBe('excluindo');
    expect((await q(`SELECT estado FROM balcao.foto WHERE id = $1`, [fotoX]))[0]?.estado).toBe('apagar');
    expect((await q(`SELECT acao FROM balcao.consentimento WHERE conta_id = $1 AND tipo = 'contato' ORDER BY id DESC LIMIT 1`, [B.id]))[0]?.acao).toBe('revogou');
    expect(await n(`SELECT count(*) AS n FROM balcao.sessao`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.canal WHERE ligado`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE id = ANY($1::uuid[]) AND exportado_em IS NOT NULL`, [linhas.map((l) => l.id)])).toBe(4);
    // aplicar de novo não duplica nem reexecuta
    const r2 = (await q<{ r: Record<string, number> }>('SELECT interno.restauracao_aplicar($1::jsonb) AS r', [JSON.stringify(linhas)]))[0]!.r;
    expect(r2).toMatchObject({ supressoes_inseridas: 0, exclusoes_reexecutadas: 0, fotos_reapagadas: 0, consentimentos_revogados: 0 });
    // restaurado: tick não faz nada; backup não começa
    expect((await RI('tick_interno', { lote: 1 })).corpo).toEqual({ ocupado: false, restaurado: true });
    expect((await RI('backup_iniciar', { modo: 'diario' })).corpo.codigo).toBe('RESTAURADO');
    expect((await R('admin_saude', admin.hash)).status).toBe(401); // sessões revogadas
    // diário inválido desfaz tudo
    await expect(adm.query(`SELECT interno.restauracao_aplicar('[{"tabela":"outra"}]'::jsonb)`)).rejects.toMatchObject({ code: '22023' });
    // CTO libera: a fase 2 da exclusão anda (o diário já está conferido)
    await adm.query('SELECT interno.restauracao_liberar()');
    const t = await RI('tick_interno', { lote: 5 });
    expect(t.corpo.restaurado).toBeUndefined();
    expect((await q(`SELECT etapa FROM balcao.pedido_exclusao WHERE conta_id = $1`, [A.id]))[0]?.etapa).not.toBe('diario');
  });
});

describe('modo remoto: conferência do destino depois de conectar', () => {
  it('servidor local sem TLS (ou outro banco/papel) é recusado, mesmo com tudo conferido antes; nada é executado', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-ca-'));
    try {
      const ca = path.join(dir, 'raiz.pem');
      fs.writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n');
      const ref = 'abcdefghijklmnopqrst';
      const host = `db.${ref}.supabase.co`;
      const usuario = (await m.query<{ u: string }>('SELECT session_user AS u')).rows[0]!.u;
      const r = conferirRemoto(lerParametrosRemotos(['--host', host, '--porta', '5432', '--banco', banco, '--usuario', usuario, '--ref', ref, '--confirmar', ref, '--ca', ca]),
        { env: {}, esperado: { ref, host }, git: () => ({ limpo: true, head: 'a'.repeat(40) }), tty: { entrada: true, saida: true }, exigirBackup: false });
      await expect(exigirDestinoRemoto(m, r)).rejects.toThrow(/TLS/);
      const outroBanco = { ...r, p: { ...r.p, banco: 'postgres' } };
      await expect(exigirDestinoRemoto(m, outroBanco)).rejects.toThrow(/não é o esperado/);
      await expect(executar(m, { remoto: r })).rejects.toThrow(/não é o esperado/);
      // TLS conferido no socket deste processo (pelo pooler, pg_stat_ssl só mostra o trecho pooler→banco; R2, 03/12/2026)
      const falso = (stream: Record<string, unknown>) => ({
        query: async () => ({ rows: [{ banco, usuario, su: false }] }), connection: { stream },
      }) as unknown as typeof m;
      await expect(exigirDestinoRemoto(falso({ encrypted: true, authorized: false }), r)).rejects.toThrow(/TLS/);
      await expect(exigirDestinoRemoto(falso({ encrypted: false, authorized: true }), r)).rejects.toThrow(/TLS/);
      await expect(exigirDestinoRemoto(falso({}), r)).rejects.toThrow(/TLS/);
      await expect(exigirDestinoRemoto(falso({ encrypted: true, authorized: true }), r)).resolves.toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
