import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/** 0470: pessoas cadastradas no /admin (lista sem e-mail nem telefone) e o pedido de um dado por vez, com motivo e registro. */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
async function rpc(fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> {
  const r = await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify({ req_id: `req-${uniq()}`.slice(0, 40) }), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
interface Conta { id: string; hash: string }
async function mkConta(nome: string, o: { cidade?: string; reaut?: boolean; papel?: 'admin' | 'moderador' } = {}): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, cidade, estado, email_confirmado_em) VALUES ($1, $2, $3, 'SP', $4, 'ativa', now())`, [id, sha(`e-${uniq()}`), nome, o.cidade ?? null]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', $3)`,
    [hash, id, o.reaut === false ? null : new Date()]);
  if (o.papel) await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, $2)`, [id, o.papel]);
  return { id, hash };
}

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0470');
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

describe('lista de pessoas (admin)', () => {
  it('só o admin vê; moderador e usuário comum recebem recusa', async () => {
    const comum = await mkConta('Pessoa Comum');
    const mod = await mkConta('Pessoa Moderadora', { papel: 'moderador' });
    expect((await rpc('admin_contas', comum.hash)).status).toBe(403);
    expect((await rpc('admin_contas', mod.hash)).status).toBe(403);
    expect((await rpc('admin_contas', null)).status).toBe(401);
  });

  it('traz cadastro, contagens, sanção e canais, sem e-mail nem telefone; busca sem acento por nome ou cidade', async () => {
    const admin = await mkConta('Admin Lista', { papel: 'admin' });
    const alvo = await mkConta('João Pereira Alvo', { cidade: 'São José dos Campos' });
    await adm.query(`INSERT INTO balcao.conta_email (conta_id, email_cifrado, nonce, chave_versao) VALUES ($1, $2, $3, 1)`, [alvo.id, crypto.randomBytes(40), crypto.randomBytes(12)]);
    const r = await rpc('admin_contas', admin.hash, { busca: 'joao pereira' });
    expect(r.status, JSON.stringify(r.corpo)).toBe(200);
    expect(r.corpo.itens).toHaveLength(1);
    const p = r.corpo.itens[0];
    expect(p).toMatchObject({ id: alvo.id, nome: 'João Pereira Alvo', uf: 'SP', cidade: 'São José dos Campos', estado: 'ativa', email_confirmado: true, papeis: [],
      anuncios_ativos: 0, anuncios_total: 0, vendas_confirmadas: 0, denuncias_abertas: 0, sancao: null, whatsapp: false, facebook: false, tem_email: true, tem_telefone: false });
    expect(typeof p.ultimo_acesso).toBe('string');
    expect(JSON.stringify(r.corpo)).not.toMatch(/@|email_cifrado|cifrado|nonce/);
    expect((await rpc('admin_contas', admin.hash, { busca: 'sao jose' })).corpo.itens.map((x: { id: string }) => x.id)).toContain(alvo.id);
    // curinga do LIKE vira texto comum
    expect((await rpc('admin_contas', admin.hash, { busca: '%%' })).corpo.itens).toHaveLength(0);
    expect(r.corpo.totais.ativa).toBeGreaterThanOrEqual(2);
  });

  it('filtra por estado, mostra a sanção em vigor e esconde conta excluída', async () => {
    const admin = await mkConta('Admin Filtro', { papel: 'admin' });
    const sus = await mkConta('Conta Suspensa Filtro');
    const r0 = await rpc('sancao_aplicar', admin.hash, { conta_id: sus.id, tipo: 'suspensao', motivo: 'fraude', fim: new Date(Date.now() + 3 * 86_400_000).toISOString() });
    expect(r0.status, JSON.stringify(r0.corpo)).toBe(201);
    const r = await rpc('admin_contas', admin.hash, { estado: 'suspensa', busca: 'Suspensa Filtro' });
    expect(r.corpo.itens).toHaveLength(1);
    expect(r.corpo.itens[0].sancao).toMatchObject({ tipo: 'suspensao', motivo: 'fraude' });
    const ex = await mkConta('Conta Excluida Filtro');
    await adm.query(`UPDATE balcao.conta SET estado = 'excluida', nome = NULL, uf = NULL, email_hmac = NULL WHERE id = $1`, [ex.id]);
    const todas = await rpc('admin_contas', admin.hash, { limite: 100 });
    expect(todas.corpo.itens.map((x: { id: string }) => x.id)).not.toContain(ex.id);
  });

  it('recusa parâmetro fora do formato', async () => {
    const admin = await mkConta('Admin Validacao', { papel: 'admin' });
    for (const dados of [{ busca: 'a' }, { estado: 'excluida' }, { limite: 0 }, { limite: 101 }, { outra: 1 }, { limite: '5' }]) {
      expect((await rpc('admin_contas', admin.hash, dados)).status, JSON.stringify(dados)).toBe(400);
    }
  });
});

describe('e-mail ou telefone de uma conta (admin)', () => {
  it('exige senha digitada de novo, devolve o dado cifrado, audita e conta no limite do dia', async () => {
    const sem = await mkConta('Admin Sem Reaut', { papel: 'admin', reaut: false });
    const admin = await mkConta('Admin Dado', { papel: 'admin' });
    const alvo = await mkConta('Alvo Do Dado');
    await adm.query(`INSERT INTO balcao.conta_email (conta_id, email_cifrado, nonce, chave_versao) VALUES ($1, $2, $3, 1)`, [alvo.id, crypto.randomBytes(40), crypto.randomBytes(12)]);
    const pedido = { conta_id: alvo.id, dado: 'email', motivo: 'Conferir cadastro suspeito' };
    expect((await rpc('admin_conta_dado', sem.hash, pedido)).corpo.codigo).toMatch(/REAUTENTICACAO/);
    const mod = await mkConta('Mod Sem Poder', { papel: 'moderador' });
    expect((await rpc('admin_conta_dado', mod.hash, pedido)).status).toBe(403);
    const r = await rpc('admin_conta_dado', admin.hash, pedido);
    expect(r.status, JSON.stringify(r.corpo)).toBe(200);
    expect(r.corpo).toMatchObject({ dado: 'email', conta_id: alvo.id, versao: 1 });
    expect(typeof r.corpo.cifrado).toBe('string');
    const aud = await adm.query(`SELECT acao, alvo_tipo, alvo_id FROM balcao.auditoria WHERE ator_id = $1`, [admin.id]);
    expect(aud.rows).toEqual([{ acao: 'conta.dados_contato', alvo_tipo: 'conta', alvo_id: alvo.id }]);
    expect((await adm.query(`SELECT motivo FROM balcao.pedido_dado_contato WHERE moderador_id = $1`, [admin.id])).rows).toEqual([{ motivo: 'Conferir cadastro suspeito' }]);
    // sem telefone cadastrado: 404 e nada registrado
    expect((await rpc('admin_conta_dado', admin.hash, { ...pedido, dado: 'telefone' })).status).toBe(404);
    expect((await adm.query(`SELECT 1 FROM balcao.pedido_dado_contato WHERE moderador_id = $1`, [admin.id])).rowCount).toBe(1);
    // limite do dia
    const lim = Number((await adm.query<{ l: number }>(`SELECT interno.cfg('dados_contato_limite_dia') AS l`)).rows[0]!.l);
    for (let i = 1; i < lim; i++) expect((await rpc('admin_conta_dado', admin.hash, pedido)).status).toBe(200);
    expect((await rpc('admin_conta_dado', admin.hash, pedido)).status).toBe(429);
  });

  it('motivo curto, dado desconhecido ou conta excluída: recusa', async () => {
    const admin = await mkConta('Admin Recusa', { papel: 'admin' });
    const alvo = await mkConta('Alvo Recusa');
    expect((await rpc('admin_conta_dado', admin.hash, { conta_id: alvo.id, dado: 'email', motivo: 'ok' })).status).toBe(400);
    expect((await rpc('admin_conta_dado', admin.hash, { conta_id: alvo.id, dado: 'cpf', motivo: 'Conferir cadastro' })).status).toBe(400);
    await adm.query(`UPDATE balcao.conta SET estado = 'excluida', nome = NULL, uf = NULL, email_hmac = NULL WHERE id = $1`, [alvo.id]);
    expect((await rpc('admin_conta_dado', admin.hash, { conta_id: alvo.id, dado: 'email', motivo: 'Conferir cadastro' })).status).toBe(404);
  });
});
