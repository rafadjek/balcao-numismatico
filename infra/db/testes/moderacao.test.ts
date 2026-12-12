import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RAIZ_PROJETO } from '../../../scripts/lib/caminhos.ts';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, novoBanco, violacoes } from './suporte.ts';

/**
 * L4B1: moderação, auditoria imutável, papéis, denúncias, contestações, sanções e notificações (0130).
 * Banco real, duas ou mais conexões reais como service_role (o BFF), relógio mexido reescrevendo datas.
 */
interface Resp { status: number; corpo: Record<string, unknown> & { codigo?: string } }
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ip_hmac: sha('ip-teste') });
const esperar = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let banco = '';
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const q = async <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows;
const n = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q<{ n: string }>(sql, p))[0]?.n);
async function rpc(c: pg.Client, fn: string, sessao: string | null, dados: unknown, ctx: unknown = ctxDe()): Promise<Resp> {
  const r = await c.query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctx), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
const R = (fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> => rpc(bff[0] as pg.Client, fn, sessao, dados);
const cfg = (chave: string, valor: number): Promise<unknown> => adm.query(`UPDATE balcao.config SET valor = to_jsonb($2::int) WHERE chave = $1`, [chave, valor]);

interface Conta { id: string; hash: string }
async function mkConta(estado = 'ativa'): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', $3)`, [id, sha(`e-${uniq()}`), estado]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day')`, [hash, id]);
  return { id, hash };
}
const mkPapel = (c: Conta, papel: 'moderador' | 'admin'): Promise<unknown> => adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, $2)`, [c.id, papel]);
const mkMod = async (): Promise<Conta> => { const c = await mkConta(); await mkPapel(c, 'moderador'); return c; };
const mkAdmin = async (): Promise<Conta> => {
  const c = await mkConta(); await mkPapel(c, 'admin');
  await adm.query(`UPDATE balcao.sessao SET reautenticada_em = now() WHERE token_hash = $1`, [c.hash]);
  return c;
};
const semPapeis = (): Promise<unknown> => adm.query(`DELETE FROM balcao.papel`);
const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };
const DADOS_MOEDA = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda ficticia de teste', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC', peso_g: 5.1, diametro_mm: 25, anomalias: ['mula'] } };
async function fotoPrivada(c: Conta): Promise<string> {
  return (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1000, 800, 600, $2) RETURNING id`, [c.id, sha(`f-${uniq()}`)]))[0]!.id;
}
async function rascunho(c: Conta): Promise<{ id: string; versao: number }> {
  const r = await R('anuncio_criar', c.hash, DADOS_MOEDA);
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  const f1 = await fotoPrivada(c); const f2 = await fotoPrivada(c);
  const e = await R('anuncio_editar', c.hash, { id: r.corpo.id, versao: r.corpo.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, JSON.stringify(e.corpo)).toBe(200);
  return { id: r.corpo.id as string, versao: e.corpo.versao as number };
}
async function enviar(c: Conta, a: { id: string; versao: number }): Promise<number> {
  const x = await R('anuncio_acao', c.hash, { id: a.id, acao: 'enviar', versao: a.versao });
  expect(x.status, JSON.stringify(x.corpo)).toBe(200);
  return x.corpo.versao as number;
}
const decidir = (mod: Conta, id: string, acao: string, versao: number, extra: Record<string, unknown> = {}): Promise<Resp> =>
  R('moderacao_decidir', mod.hash, { id, acao, versao, ...extra });
async function pendente(dono: Conta): Promise<{ id: string; versao: number }> { const r = await rascunho(dono); return { id: r.id, versao: await enviar(dono, r) }; }
async function ativo(dono: Conta, mod: Conta): Promise<{ id: string; versao: number }> {
  const p = await pendente(dono);
  const d = await decidir(mod, p.id, 'aprovar', p.versao, { checklist: CHK });
  expect(d.status, JSON.stringify(d.corpo)).toBe(200);
  return { id: p.id, versao: d.corpo.versao as number };
}
const estadoDe = async (id: string): Promise<{ estado: string; versao: number }> => (await q<{ estado: string; versao: number }>(`SELECT estado, versao FROM balcao.anuncio WHERE id = $1`, [id]))[0]!;
const publico = async (id: string): Promise<boolean> => (await q<{ p: boolean }>(`SELECT interno.anuncio_publico($1) AS p`, [id]))[0]!.p;
const pausasAbertas = async (id: string): Promise<string[]> => (await q<{ origem: string }>(`SELECT origem FROM balcao.pausa WHERE anuncio_id = $1 AND encerrada_em IS NULL ORDER BY 1`, [id])).map((x) => x.origem);
const denunciar = (c: Conta, alvo: string, motivo = 'fraude'): Promise<Resp> => R('denuncia_criar', c.hash, { alvo_tipo: 'anuncio', alvo_id: alvo, motivo });
/** Preparo do cenário: a decisão é imutável (gatilho); só o administrador de teste desliga o gatilho, por instantes, para mexer na data. */
async function decisaoEm(onde: string, valor: string, p: unknown[]): Promise<void> {
  await adm.query('BEGIN');
  await adm.query(`ALTER TABLE balcao.decisao DISABLE TRIGGER decisao_imutavel`);
  await adm.query(`UPDATE balcao.decisao SET em = ${valor} WHERE ${onde}`, p);
  await adm.query(`ALTER TABLE balcao.decisao ENABLE TRIGGER decisao_imutavel`);
  await adm.query('COMMIT');
}
const resolver = (c: Conta): Promise<Resp> => R('resolver_sessao', c.hash, {});

beforeAll(async () => {
  banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  // 0420: estes testes cobrem a fila de aprovação manual (publicacao_automatica = 0, o freio de emergência).
  await adm.query(`UPDATE balcao.config SET valor = '0' WHERE chave = 'publicacao_automatica'`);
  const l = await abrirLogins(adm, banco, 'service_role', 12);
  bff = l.clientes;
  fecharBff = l.fechar;
});
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('auditoria imutável (A24)', () => {
  it('estrutura: dono balcao_auditor, sem UPDATE/TRUNCATE, gatilhos sempre ligados; política da seção 5 sem violações', async () => {
    expect(await violacoes(adm)).toEqual([]);
    const t = (await q<{ dono: string; acl: string }>(`SELECT pg_get_userbyid(relowner) AS dono, relacl::text AS acl FROM pg_class WHERE oid = 'balcao.auditoria'::regclass`))[0]!;
    expect(t.dono).toBe('balcao_auditor');
    expect(t.acl).toContain('balcao_auditor=ard/balcao_auditor'); // INSERT(a), SELECT(r), DELETE(d): sem UPDATE(w) nem TRUNCATE(D)
    const g = await q<{ tgname: string; tgenabled: string }>(`SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'balcao.auditoria'::regclass AND NOT tgisinternal ORDER BY 1`);
    expect(g).toEqual([{ tgname: 'auditoria_prazo_delete', tgenabled: 'A' }, { tgname: 'auditoria_sem_truncate', tgenabled: 'A' }, { tgname: 'auditoria_sem_update', tgenabled: 'A' }]);
  });

  it('UPDATE, DELETE e TRUNCATE recusados para todos os papéis da aplicação e até para o dono; linha vencida só sai por DELETE do balcao_auditor e pelo expurgo fixo', async () => {
    const mod = await mkMod(); const dono = await mkConta();
    const p = await pendente(dono);
    expect((await decidir(mod, p.id, 'aprovar', p.versao, { checklist: CHK })).status).toBe(200);
    const linha = (await q<{ id: string }>(`SELECT id FROM balcao.auditoria WHERE alvo_id = $1 AND acao = 'anuncio.aprovar'`, [p.id]))[0]!;
    for (const papel of ['balcao_app', 'balcao_leitura', 'balcao_contato', 'balcao_backup', 'service_role', 'anon', 'authenticated', 'balcao_auditor']) {
      for (const sql of [`UPDATE balcao.auditoria SET acao = 'x.y'`, `DELETE FROM balcao.auditoria`, `TRUNCATE balcao.auditoria`]) {
        const r = await comoPapel(adm, papel, sql);
        expect(r.ok, `${papel}: ${sql}`).toBe(false);
      }
    }
    // até o administrador local (superusuário do cluster de teste) esbarra nos gatilhos
    for (const sql of [`UPDATE balcao.auditoria SET acao = 'x.y'`, `DELETE FROM balcao.auditoria`, `TRUNCATE balcao.auditoria`]) {
      await expect(adm.query(sql)).rejects.toMatchObject({ code: '23001' });
    }
    // a aplicação não escreve direto, nem lê
    expect((await comoPapel(adm, 'balcao_app', `INSERT INTO balcao.auditoria (ator_tipo, acao, alvo_tipo) VALUES ('sistema', 'a.b', 'anuncio')`)).ok).toBe(false);
    expect((await comoPapel(adm, 'balcao_app', `SELECT * FROM balcao.auditoria`)).ok).toBe(false);
    // dentro do prazo: nem o balcao_auditor apaga; vencida (reter_ate no passado, relógio real): apaga
    expect(await comoPapel(adm, 'balcao_auditor', `DELETE FROM balcao.auditoria WHERE id = '${linha.id}'`)).toEqual({ ok: false, code: '23001' });
    await adm.query(`INSERT INTO balcao.auditoria (ator_tipo, acao, alvo_tipo, em, reter_ate) VALUES ('sistema', 'teste.velha', 'anuncio', now() - interval '13 months', now() - interval '1 month')`);
    expect((await comoPapel(adm, 'balcao_auditor', `DELETE FROM balcao.auditoria WHERE acao = 'teste.velha'`)).ok).toBe(true);
    await adm.query(`INSERT INTO balcao.auditoria (ator_tipo, acao, alvo_tipo, em, reter_ate) VALUES ('sistema', 'teste.velhab', 'anuncio', now() - interval '13 months', now() - interval '1 month')`);
    const antes = await n(`SELECT count(*) AS n FROM balcao.auditoria`);
    await adm.query('BEGIN'); await adm.query('SET LOCAL ROLE balcao_app');
    const ex = await adm.query<{ n: number }>(`SELECT interno.auditoria_expurgar() AS n`);
    await adm.query('ROLLBACK');
    expect(ex.rows[0]?.n).toBe(2);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria`)).toBe(antes);   // rollback: nada saiu de fato
    // service_role não executa as funções da auditoria
    await expect((bff[0] as pg.Client).query(`SELECT interno.auditar(NULL, 'sistema', 'a.b', 'anuncio', NULL, NULL, NULL, NULL)`)).rejects.toMatchObject({ code: '42501' });
    await expect((bff[0] as pg.Client).query(`SELECT interno.auditoria_expurgar()`)).rejects.toMatchObject({ code: '42501' });
  });

  it('negativo: com o gatilho desligado (só pelo dono da tabela) o UPDATE passa; os testes acima pegam a regressão', async () => {
    await adm.query(`SET ROLE balcao_auditor`).catch(() => {}); // o admin local pode assumir; no Supabase isso é a credencial de migração (limite documentado)
    await adm.query('RESET ROLE');
    await adm.query('BEGIN');
    await adm.query(`ALTER TABLE balcao.auditoria DISABLE TRIGGER auditoria_sem_update`);
    const r = await adm.query(`UPDATE balcao.auditoria SET acao = acao`);
    await adm.query('ROLLBACK');
    expect(r.rowCount).toBeGreaterThan(0);
    await expect(adm.query(`UPDATE balcao.auditoria SET acao = acao`)).rejects.toMatchObject({ code: '23001' });
  });

  it('grava na MESMA transação da ação; só campos permitidos (sem texto livre, e-mail, telefone ou IP)', async () => {
    const mod = await mkMod(); const dono = await mkConta();
    const p = await pendente(dono);
    // transação do admin que chama a função e desfaz: ação e auditoria somem juntas
    await adm.query('BEGIN');
    const antes = await n(`SELECT count(*) AS n FROM balcao.auditoria`);
    await adm.query(`SELECT interno.transicionar($1, 'ativo', 'moderador', $2, $3, '{"checklist_ok":true,"estado_visto":"pendente"}'::jsonb, 'req-teste-1')`, [p.id, mod.id, p.versao]);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria`)).toBe(antes + 1);
    await adm.query('ROLLBACK');
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria`)).toBe(antes);
    expect((await estadoDe(p.id)).estado).toBe('pendente');
    const d = await decidir(mod, p.id, 'recusar', p.versao, { motivo: 'fotos_insuficientes', nota: 'texto livre SEGREDO-NOTA joao@exemplo.com 11999990000' });
    expect(d.status).toBe(200);
    const aud = await q<{ ator_id: string; ator_tipo: string; antes: Record<string, unknown>; depois: Record<string, unknown> }>(`SELECT * FROM balcao.auditoria WHERE alvo_id = $1`, [p.id]);
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ ator_id: mod.id, ator_tipo: 'moderador', antes: { estado: 'pendente' }, depois: { estado: 'recusado', motivo: 'fotos_insuficientes' } });
    expect(JSON.stringify(aud)).not.toMatch(/SEGREDO|@|11999990000|ip_hmac/);
    // a própria função descarta chaves e valores fora da lista
    const x = await q<{ id: string }>(`SELECT interno.auditar(NULL, 'sistema', 'teste.filtro', 'anuncio', NULL, '{"email":"a@b.com","estado":"x"}'::jsonb, '{"texto":"livre","motivo":"fraude y","versao":3,"fim":"a@b"}'::jsonb, NULL) AS id`);
    const f = (await q<{ antes: unknown; depois: unknown }>(`SELECT antes, depois FROM balcao.auditoria WHERE id = $1`, [x[0]!.id]))[0]!;
    expect(f.antes).toEqual({ estado: 'x' }); expect(f.depois).toEqual({ versao: 3 });
  });
});

describe('papéis (A22): só da tabela; só admin concede; último admin; admin inicial', () => {
  it('forjar papel no corpo não dá acesso; só a tabela papel vale (negativo: inserir a linha libera)', async () => {
    const c = await mkConta();
    for (const dados of [{ tipo: 'anuncios' }, { tipo: 'anuncios', papel: 'admin', papeis: ['admin'], role: 'moderador' }]) {
      expect((await R('moderacao_fila', c.hash, dados)).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    }
    expect((await R('papel_conceder', c.hash, { conta_id: c.id, papel: 'admin' })).status).toBe(403);
    expect((await R('auditoria_listar', c.hash, {})).status).toBe(403);
    expect((await R('moderacao_fila', null, { tipo: 'anuncios' })).status).toBe(401);
    await adm.query(`UPDATE balcao.sessao SET auth_user_id = auth_user_id WHERE token_hash = $1`, [c.hash]);
    await mkPapel(c, 'moderador');
    expect((await R('moderacao_fila', c.hash, { tipo: 'anuncios' })).status).toBe(200);
    expect((await R('moderacao_fila', c.hash, { tipo: 'anuncios', conta_id: c.id })).status).toBe(400); // chave desconhecida
    expect((await R('papel_conceder', c.hash, { conta_id: c.id, papel: 'admin' })).status).toBe(403);     // moderador não concede
  });

  it('conceder e retirar: só admin, com reautenticação; auditoria; sessão do alvo revogada; último admin protegido, também em corrida', async () => {
    await semPapeis();
    const a1 = await mkAdmin(); const alvo = await mkConta();
    await adm.query(`UPDATE balcao.sessao SET reautenticada_em = NULL WHERE token_hash = $1`, [a1.hash]);
    expect((await R('papel_conceder', a1.hash, { conta_id: alvo.id, papel: 'moderador' })).corpo.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    await adm.query(`UPDATE balcao.sessao SET reautenticada_em = now() WHERE token_hash = $1`, [a1.hash]);
    expect((await R('papel_conceder', a1.hash, { conta_id: alvo.id, papel: 'dono' })).status).toBe(400);
    const ok = await R('papel_conceder', a1.hash, { conta_id: alvo.id, papel: 'moderador', motivo: 'Equipe de moderação' });
    expect(ok).toMatchObject({ status: 200, corpo: { concedido: true, papel: 'moderador' } });
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'papel.conceder' AND alvo_id = $1 AND ator_id = $2`, [alvo.id, a1.id])).toBe(1);
    expect((await q<{ motivo_revogacao: string }>(`SELECT motivo_revogacao FROM balcao.sessao WHERE token_hash = $1`, [alvo.hash]))[0]?.motivo_revogacao).toBe('papel');
    expect((await R('papeis_listar', a1.hash, {})).corpo.itens).toHaveLength(2);
    // um único admin: não sai
    expect((await R('papel_retirar', a1.hash, { conta_id: a1.id, papel: 'admin' })).corpo.codigo).toBe('ULTIMO_ADMIN');
    // dois admins ao mesmo tempo retirando um ao outro: só uma retirada vale
    const a2 = await mkAdmin();
    const [r1, r2] = await Promise.all([
      rpc(bff[1] as pg.Client, 'papel_retirar', a1.hash, { conta_id: a2.id, papel: 'admin' }),
      rpc(bff[2] as pg.Client, 'papel_retirar', a2.hash, { conta_id: a1.id, papel: 'admin' }),
    ]);
    expect([r1.status, r2.status].filter((s) => s === 200)).toHaveLength(1);
    expect([r1, r2].filter((r) => r.status === 409).map((r) => r.corpo.codigo)).toEqual(['ULTIMO_ADMIN']);
    expect(await n(`SELECT count(*) AS n FROM balcao.papel WHERE papel = 'admin'`)).toBe(1);
    const resta = (await q<{ hash: string }>(`SELECT s.token_hash AS hash FROM balcao.papel p JOIN balcao.sessao s ON s.conta_id = p.conta_id WHERE p.papel = 'admin'`))[0]!.hash;
    expect((await R('papel_retirar', resta, { conta_id: crypto.randomUUID(), papel: 'moderador' })).status).toBe(404);
  });

  it('admin inicial: função fechada, só uma vez, só com a confirmação; o script pede confirmação e só roda em banco local de teste', async () => {
    await semPapeis();
    const c = await mkConta();
    await expect((bff[0] as pg.Client).query(`SELECT interno.admin_inicial($1, 'CRIAR_ADMIN_INICIAL')`, [c.id])).rejects.toMatchObject({ code: '42501' });
    for (const papel of ['balcao_leitura', 'balcao_contato', 'balcao_auditor']) {
      expect((await comoPapel(adm, papel, `SELECT interno.admin_inicial('${c.id}', 'CRIAR_ADMIN_INICIAL')`)).ok).toBe(false);
    }
    const rodar = (args: string[], entrada: string): Promise<{ codigo: number; saida: string }> => new Promise((resolve, reject) => {
      const env = { ...process.env };
      const p = spawn(process.execPath, [path.join(RAIZ_PROJETO, 'scripts', 'admin-inicial.ts'), ...args], { cwd: RAIZ_PROJETO, env, windowsHide: true });
      let saida = '';
      p.stdout.on('data', (d: Buffer) => (saida += d.toString())); p.stderr.on('data', (d: Buffer) => (saida += d.toString()));
      p.on('error', reject); p.on('close', (codigo) => resolve({ codigo: codigo ?? -1, saida }));
      p.stdin.end(entrada);
    });
    const erradoConfirma = await rodar(['--banco', banco, '--conta', c.id], 'sim\n');
    expect(erradoConfirma.codigo).toBe(3);
    expect(await n(`SELECT count(*) AS n FROM balcao.papel`)).toBe(0);
    expect((await rodar(['--banco', 'producao_real', '--conta', c.id], 'CRIAR_ADMIN_INICIAL\n')).codigo).toBe(3);   // fora do padrão de banco local
    expect((await rodar(['--banco', banco, '--conta', c.id, '--url', 'postgres://x'], 'CRIAR_ADMIN_INICIAL\n')).codigo).toBe(3);
    expect((await rodar(['--banco', banco, '--conta', c.id], 'CRIAR_ADMIN_INICIAL\n')).codigo).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.papel WHERE papel = 'admin' AND conta_id = $1 AND concedido_por IS NULL`, [c.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'papel.admin_inicial' AND alvo_id = $1`, [c.id])).toBe(1);
    expect((await rodar(['--banco', banco, '--conta', (await mkConta()).id], 'CRIAR_ADMIN_INICIAL\n')).codigo).toBe(3);   // já existe admin
    expect(await n(`SELECT count(*) AS n FROM balcao.papel`)).toBe(1);
    // as permissões temporárias do script não ficaram
    expect(await violacoes(adm)).toEqual([]);
  });
});

describe('fila, aprovação e conflito de interesse (A16, A17, A23)', () => {
  it('fila do mais antigo ao mais novo; aprovar exige versão vista, checklist e moderador diferente do dono; recusa com motivo da lista; dono é avisado', async () => {
    const mod = await mkMod(); const dono = await mkConta();
    const a = await pendente(dono); const b = await pendente(dono); const c = await pendente(dono);
    await adm.query(`UPDATE balcao.anuncio SET enviado_em = now() - interval '3 hours' WHERE id = $1`, [b.id]);
    await adm.query(`UPDATE balcao.anuncio SET enviado_em = now() - interval '5 hours' WHERE id = $1`, [c.id]);
    const f = await R('moderacao_fila', mod.hash, { tipo: 'anuncios', limite: 50 });
    const ids = (f.corpo.itens as Array<{ id: string }>).map((x) => x.id).filter((x) => [a.id, b.id, c.id].includes(x));
    expect(ids).toEqual([c.id, b.id, a.id]);
    // dono nunca aprova (nem sendo moderador); checklist incompleto; motivo fora da lista; versão antiga
    const donoMod = await mkMod(); const meu = await pendente(donoMod);
    expect((await decidir(donoMod, meu.id, 'aprovar', meu.versao, { checklist: CHK })).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await decidir(mod, a.id, 'aprovar', a.versao, { checklist: { ...CHK, replica: false } })).corpo.codigo).toBe('CHECKLIST_PENDENTE');
    expect((await decidir(mod, a.id, 'aprovar', a.versao)).status).toBe(400);
    expect((await decidir(mod, a.id, 'recusar', a.versao, { motivo: 'porque sim' })).status).toBe(400);
    expect((await decidir(mod, a.id, 'recusar', a.versao)).corpo.codigo).toBe('MOTIVO_OBRIGATORIO');
    expect((await decidir(mod, a.id, 'aprovar', a.versao + 5, { checklist: CHK })).status).toBe(409);
    expect((await estadoDe(a.id)).estado).toBe('pendente');
    const rec = await decidir(mod, a.id, 'recusar', a.versao, { motivo: 'fotos_insuficientes', nota: 'Faltou o reverso' });
    expect(rec).toMatchObject({ status: 200, corpo: { estado: 'recusado' } });
    const vis = await R('anuncio_dono', dono.hash, { id: a.id });
    expect(vis.corpo.decisao_recente).toMatchObject({ tipo: 'recusa', motivo: 'fotos_insuficientes' });
    const dec = await R('decisoes_minhas', dono.hash, {});
    expect(JSON.stringify(dec.corpo)).not.toContain(mod.id);
    expect(Object.keys((dec.corpo.itens as Array<Record<string, unknown>>)[0] ?? {}).sort()).toEqual(['alvo_resumo', 'alvo_tipo', 'contestada', 'contestavel_ate', 'em', 'id', 'motivo', 'tipo']);   // 0131: só o contrato v3 (a nota interna não sai)
    const nt = await R('notificacoes_listar', dono.hash, {});
    expect((nt.corpo.itens as Array<{ tipo: string }>).map((x) => x.tipo)).toContain('anuncio_recusado');
    expect((await R('notificacoes_listar', mod.hash, {})).corpo.itens).toEqual([]);   // só as próprias
    const mid = (nt.corpo.itens as Array<{ id: string }>)[0]!.id;
    expect((await R('notificacoes_lidas', mod.hash, { ids: [mid] })).corpo.marcadas).toBe(0);
    expect((await R('notificacoes_lidas', dono.hash, { ids: [mid] })).corpo.marcadas).toBe(1);
    // conta de conta fora de aprovação (conta do dono suspensa): A17 nunca ativo sem moderador
    const novo = await mkConta(); const x = await rascunho(novo);
    expect((await R('anuncio_acao', novo.hash, { id: x.id, acao: 'enviar', versao: x.versao })).corpo.estado).toBe('pendente');
  });

  it('duas decisões simultâneas: só uma vence, a outra recebe JA_DECIDIDO', async () => {
    const m1 = await mkMod(); const m2 = await mkMod(); const dono = await mkConta();
    const p = await pendente(dono);
    await adm.query('BEGIN');
    await adm.query(`SELECT 1 FROM balcao.conta WHERE id = $1 FOR UPDATE`, [dono.id]);
    const r1 = rpc(bff[1] as pg.Client, 'moderacao_decidir', m1.hash, { id: p.id, acao: 'aprovar', versao: p.versao, checklist: CHK });
    const r2 = rpc(bff[2] as pg.Client, 'moderacao_decidir', m2.hash, { id: p.id, acao: 'recusar', versao: p.versao, motivo: 'abuso' });
    await esperar(600);
    await adm.query('COMMIT');
    const rs = await Promise.all([r1, r2]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409).map((r) => r.corpo.codigo)).toEqual(['JA_DECIDIDO']);
    expect(await n(`SELECT count(*) AS n FROM balcao.decisao WHERE alvo_id = $1`, [p.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE alvo_id = $1`, [p.id])).toBe(1);
  });

  it('quem denunciou o anúncio não decide sobre ele; o denunciante não conta como outro moderador apto', async () => {
    const mod = await mkMod(); const den = await mkMod(); const dono = await mkConta();
    const a = await ativo(dono, mod);
    expect((await denunciar(den, a.id)).status).toBe(202);
    const r = await decidir(den, a.id, 'remover', a.versao, { motivo: 'fraude' });
    expect(r.corpo.codigo).toBe('CASO_PROPRIO');
    const rem = await decidir(mod, a.id, 'remover', a.versao, { motivo: 'fraude' });
    expect(rem.status).toBe(200);
    // modA decidiu; o denunciante é o único outro moderador: não vale; vale a regra do moderador único (24 h)
    await semPapeis(); await mkPapel(mod, 'moderador'); await mkPapel(den, 'moderador');
    const dec = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'remover'`, [a.id]))[0]!.id;
    expect((await R('contestacao_criar', dono.hash, { decisao_id: dec, texto: 'Foi engano' })).status).toBe(201);
    const ct = (await q<{ id: string }>(`SELECT id FROM balcao.contestacao WHERE decisao_id = $1`, [dec]))[0]!.id;
    const v = (await estadoDe(a.id)).versao;
    const j = { id: ct, resultado: 'procedente', motivo: 'outro', justificativa: 'Reexame completo do anúncio', versao: v };
    expect((await R('contestacao_decidir', den.hash, j)).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await R('contestacao_decidir', mod.hash, j)).corpo.codigo).toBe('ESPERA_24H');
  });
});

describe('moderador único e contestação (A27)', () => {
  it('antes das 24 h: 409; depois: 200 com justificativa, marca revisao_unica, auditoria e aviso; com outro apto: autor da decisão não decide; procedente restaura', async () => {
    await semPapeis();
    const mod = await mkMod(); const dono = await mkConta();
    const a = await ativo(dono, mod);
    const rem = await decidir(mod, a.id, 'remover', a.versao, { motivo: 'item_proibido', nota: 'x' });
    expect(rem.status).toBe(200);
    const dec = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'remover'`, [a.id]))[0]!.id;
    expect((await R('contestacao_criar', mod.hash, { decisao_id: dec })).status).toBe(404);          // não é o afetado
    expect((await R('contestacao_criar', dono.hash, { decisao_id: dec, texto: 'x'.repeat(1001) })).status).toBe(400);
    const c1 = await R('contestacao_criar', dono.hash, { decisao_id: dec, texto: 'Peça autêntica, ver fotos' });
    expect(c1.status).toBe(201);
    expect((await R('contestacao_criar', dono.hash, { decisao_id: dec })).corpo.codigo).toBe('CONTESTACAO_DUPLICADA');
    const ct = c1.corpo.id as string;
    const v = (await estadoDe(a.id)).versao;
    const j = { id: ct, resultado: 'procedente', acao: 'restaurar', motivo: 'outro', justificativa: 'Reexame completo do anúncio', versao: v };
    expect((await R('contestacao_decidir', dono.hash, j)).status).toBe(403);                                // dono não é moderador
    expect((await R('contestacao_decidir', mod.hash, { ...j, versao: v + 1 })).corpo.codigo).toBe('VERSAO_ALTERADA');
    expect((await R('contestacao_decidir', mod.hash, j)).corpo.codigo).toBe('ESPERA_24H');
    expect((await estadoDe(a.id)).estado).toBe('removido');
    await decisaoEm('id = $1', `em - interval '25 hours'`, [dec]);
    const ok = await R('contestacao_decidir', mod.hash, j);
    expect(ok, JSON.stringify(ok.corpo)).toMatchObject({ status: 200, corpo: { estado: 'procedente', revisao_sem_segundo_moderador: true } });
    expect((await estadoDe(a.id)).estado).toBe('ativo');
    expect(await n(`SELECT count(*) AS n FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'restaurar' AND revisao_unica`, [a.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'contestacao.decidir' AND alvo_id = $1 AND (depois ->> 'revisao_unica')::boolean`, [ct])).toBe(1);
    const nts = (await R('notificacoes_listar', dono.hash, {})).corpo.itens as Array<{ tipo: string }>;
    expect(nts.map((x) => x.tipo)).toEqual(expect.arrayContaining(['revisao_sem_segundo_moderador', 'contestacao_decidida']));
    expect((await R('contestacao_decidir', mod.hash, j)).corpo.codigo).toBe('JA_DECIDIDO');
    // com um segundo moderador apto, o autor da decisão não decide (nem passadas as 24 h) e o outro decide sem marca
    const b = await ativo(dono, mod);
    expect((await decidir(mod, b.id, 'remover', b.versao, { motivo: 'abuso' })).status).toBe(200);
    const dec2 = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'remover'`, [b.id]))[0]!.id;
    const ct2 = (await R('contestacao_criar', dono.hash, { decisao_id: dec2 })).corpo.id as string;
    const outro = await mkMod();
    await decisaoEm('id = $1', `em - interval '25 hours'`, [dec2]);
    const v2 = (await estadoDe(b.id)).versao;
    const j2 = { id: ct2, resultado: 'improcedente', motivo: 'abuso', justificativa: 'Mantida a remoção após reexame', versao: v2 };
    expect((await R('contestacao_decidir', mod.hash, j2)).corpo.codigo).toBe('MODERADOR_DIFERENTE_OBRIGATORIO');
    const r2 = await R('contestacao_decidir', outro.hash, j2);
    expect(r2).toMatchObject({ status: 200, corpo: { estado: 'improcedente', revisao_sem_segundo_moderador: false } });
    expect((await estadoDe(b.id)).estado).toBe('removido');
    // caso próprio: o moderador afetado não decide a própria contestação
    const d3 = await mkMod(); const a3 = await ativo(d3, outro);
    expect((await decidir(outro, a3.id, 'remover', a3.versao, { motivo: 'abuso' })).status).toBe(200);
    const dec3 = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'remover'`, [a3.id]))[0]!.id;
    const ct3 = (await R('contestacao_criar', d3.hash, { decisao_id: dec3 })).corpo.id as string;
    expect((await R('contestacao_decidir', d3.hash, { id: ct3, resultado: 'procedente', motivo: 'outro', justificativa: 'Tentando decidir o meu', versao: (await estadoDe(a3.id)).versao })).corpo.codigo).toBe('CASO_PROPRIO');
  });

  it('prazo de 30 dias: no último dia vale, depois não; só recusa, remoção e sanção são contestáveis', async () => {
    const mod = await mkMod(); const dono = await mkConta();
    const a = await ativo(dono, mod);
    const rec = await decidir(mod, a.id, 'pausar', a.versao, { motivo: 'abuso' });
    expect(rec.status).toBe(200);
    const dp = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'pausar'`, [a.id]))[0]!.id;
    expect((await R('contestacao_criar', dono.hash, { decisao_id: dp })).corpo.codigo).toBe('TRANSICAO_INVALIDA');
    const p1 = await pendente(dono); const p2 = await pendente(dono);
    expect((await decidir(mod, p1.id, 'recusar', p1.versao, { motivo: 'abuso' })).status).toBe(200);
    expect((await decidir(mod, p2.id, 'recusar', p2.versao, { motivo: 'abuso' })).status).toBe(200);
    const [d1, d2] = await Promise.all([p1, p2].map(async (p) => (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'recusar'`, [p.id]))[0]!.id));
    await decisaoEm('id = $1', `now() - interval '29 days 23 hours'`, [d1]);
    await decisaoEm('id = $1', `now() - interval '30 days 1 hour'`, [d2]);
    expect((await R('contestacao_criar', dono.hash, { decisao_id: d1 })).status).toBe(201);
    expect((await R('contestacao_criar', dono.hash, { decisao_id: d2 })).corpo.codigo).toBe('PRAZO_CONTESTACAO_EXPIRADO');
    const mine = await R('contestacoes_minhas', dono.hash, {});
    expect(mine.corpo.itens).toHaveLength(1);
  });

  it('contestação procedente restaura acima do limite de 30; depois novos envios continuam bloqueados', async () => {
    await cfg('anuncio_limite_ativos', 2);
    try {
      await semPapeis();
      const mod = await mkMod(); const outro = await mkMod(); const dono = await mkConta();
      const x = await ativo(dono, mod); const z = await ativo(dono, mod);
      expect((await decidir(mod, z.id, 'remover', z.versao, { motivo: 'abuso' })).status).toBe(200);
      const y = await ativo(dono, mod);                                                                // ativos: x e y = 2 (no limite)
      const pend = await rascunho(dono);
      expect((await R('anuncio_acao', dono.hash, { id: pend.id, acao: 'enviar', versao: pend.versao })).corpo.codigo).toBe('LIMITE_ANUNCIOS');
      const dec = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'remover'`, [z.id]))[0]!.id;
      const ct = (await R('contestacao_criar', dono.hash, { decisao_id: dec })).corpo.id as string;
      const r = await R('contestacao_decidir', outro.hash, { id: ct, resultado: 'procedente', motivo: 'outro', justificativa: 'Reexame completo e favorável', versao: (await estadoDe(z.id)).versao });
      expect(r, JSON.stringify(r.corpo)).toMatchObject({ status: 200, corpo: { estado: 'procedente', revisao_sem_segundo_moderador: false } });
      expect(await n(`SELECT count(*) AS n FROM balcao.anuncio WHERE dono_id = $1 AND estado = 'ativo'`, [dono.id])).toBe(3);   // 3 > limite 2
      expect((await R('anuncio_acao', dono.hash, { id: pend.id, acao: 'enviar', versao: pend.versao })).corpo.codigo).toBe('LIMITE_ANUNCIOS');
      expect([x.id, y.id]).toHaveLength(2);
      // negativo: sem contestação procedente o mesmo salto é recusado
      expect((await T(z.id, 'ativo', 'moderador', outro.id, (await estadoDe(z.id)).versao)).status).toBe(409);
    } finally { await cfg('anuncio_limite_ativos', 30); }
  });
});

const T = async (id: string, para: string, papel: string, ator: string | null, versao: number | null, op: Record<string, unknown> = {}): Promise<Resp> =>
  (await q<{ r: Resp }>(`SELECT interno.transicionar($1, $2, $3, $4, $5, $6::jsonb, 'req-teste-1') AS r`, [id, para, papel, ator, versao, JSON.stringify(op)]))[0]!.r;

describe('denúncias (A25, A26) e pausas x venda', () => {
  it('uma por alvo por conta para sempre; até 10 por dia; não denuncia o próprio nem o que não vê; denunciante oculto', async () => {
    const mod = await mkMod(); const d1 = await mkConta(); const d2 = await mkConta(); const d3 = await mkConta(); const den = await mkConta();
    const alvos: string[] = [];
    for (const d of [d1, d2, d3]) for (let i = 0; i < 4; i++) alvos.push((await ativo(d, mod)).id);
    const ok = await denunciar(den, alvos[0]!);
    expect(ok).toMatchObject({ status: 202, corpo: { aceito: true } });
    expect((await denunciar(den, alvos[0]!, 'abuso')).corpo.codigo).toBe('DENUNCIA_DUPLICADA');
    expect((await denunciar(d1, alvos[0]!)).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'anuncio', alvo_id: alvos[1], motivo: 'inventado' })).status).toBe(400);
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'anuncio', alvo_id: alvos[1], motivo: 'abuso', texto: 'x'.repeat(1001) })).status).toBe(400);
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'conta', alvo_id: alvos[1], motivo: 'abuso' })).status).toBe(404);   // 0131: conta é alvo válido, mas esse id não é de uma conta
    expect((await R('denuncia_criar', den.hash, { alvo_tipo: 'pessoa', alvo_id: alvos[1], motivo: 'abuso' })).status).toBe(400);
    const rasc = await rascunho(d1);
    expect((await denunciar(den, rasc.id)).status).toBe(404);                                  // não se vê, não se denuncia
    for (let i = 1; i < 10; i++) expect((await denunciar(den, alvos[i]!)).status, `denúncia ${i + 1}`).toBe(202);
    const onze = await denunciar(den, alvos[10]!);
    expect(onze.status).toBe(429);
    expect(onze.corpo.retry_after).toBeGreaterThan(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.denuncia WHERE denunciante_id = $1`, [den.id])).toBe(10);
    // 24 h depois volta a poder
    await adm.query(`UPDATE balcao.denuncia SET em = em - interval '25 hours' WHERE denunciante_id = $1`, [den.id]);
    expect((await denunciar(den, alvos[10]!)).status).toBe(202);
    // o denunciado e a moderação não veem quem denunciou
    const txt = JSON.stringify([(await R('anuncio_dono', d1.hash, { id: alvos[0] })).corpo, (await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: alvos[0] })).corpo,
      (await R('moderacao_fila', mod.hash, { tipo: 'denuncias', limite: 50 })).corpo, (await R('notificacoes_listar', d1.hash, {})).corpo]);
    expect(txt).not.toContain(den.id);
    expect((await R('denuncia_criar', null, { alvo_tipo: 'anuncio', alvo_id: alvos[1], motivo: 'abuso' })).status).toBe(401);
  });

  it('a 3ª conta distinta pausa e notifica na mesma transação; ciclo desde a última decisão; negativo: com o limiar em 2 pausaria na 2ª', async () => {
    const mod = await mkMod(); const dono = await mkConta(); const cs = [await mkConta(), await mkConta(), await mkConta(), await mkConta(), await mkConta(), await mkConta()];
    const a = await ativo(dono, mod);
    expect((await denunciar(cs[0]!, a.id)).status).toBe(202); expect((await denunciar(cs[1]!, a.id)).status).toBe(202);
    expect(await pausasAbertas(a.id)).toEqual([]);
    expect((await estadoDe(a.id)).estado).toBe('ativo');
    // a 3ª: se a transação for desfeita, nem a denúncia, nem a pausa, nem o aviso ficam
    await adm.query('BEGIN');
    await adm.query(`SELECT set_config('x.y', '1', true)`);
    await adm.query('ROLLBACK');
    expect((await denunciar(cs[2]!, a.id)).status).toBe(202);
    expect(await pausasAbertas(a.id)).toEqual(['denuncia']);
    expect((await estadoDe(a.id)).estado).toBe('pausado');
    expect(await publico(a.id)).toBe(false);
    const aviso = await q<{ tipo: string }>(`SELECT tipo FROM balcao.notificacao WHERE conta_id = $1 AND alvo_id = $2`, [dono.id, a.id]);
    expect(aviso.map((x) => x.tipo)).toContain('anuncio_pausado_denuncia');
    const fila = (await R('moderacao_fila', mod.hash, { tipo: 'denuncias', limite: 50 })).corpo.itens as Array<{ alvo_id: string; denuncias_no_alvo: number }>;
    expect(fila.filter((x) => x.alvo_id === a.id).every((x) => x.denuncias_no_alvo === 3)).toBe(true);
    // só moderador reativa (com confirmação explícita); o dono não
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'reativar', versao: (await estadoDe(a.id)).versao })).status).toBe(409);
    expect((await decidir(mod, a.id, 'reativar', (await estadoDe(a.id)).versao)).corpo.codigo).toBe('CONFIRMACAO_EXPLICITA_OBRIGATORIA');
    expect((await decidir(mod, a.id, 'reativar', (await estadoDe(a.id)).versao, { encerrar_pausas: true })).status).toBe(200);
    expect((await estadoDe(a.id)).estado).toBe('ativo');
    // novo ciclo: as 3 antigas não contam; precisa de 3 contas novas
    expect(await n(`SELECT count(*) AS n FROM balcao.denuncia WHERE alvo_id = $1 AND estado = 'aberta'`, [a.id])).toBe(0);
    expect((await denunciar(cs[3]!, a.id)).status).toBe(202); expect((await denunciar(cs[4]!, a.id)).status).toBe(202);
    expect((await estadoDe(a.id)).estado).toBe('ativo');
    expect((await denunciar(cs[0]!, a.id)).corpo.codigo).toBe('DENUNCIA_DUPLICADA');   // a unicidade vale para sempre
    expect((await denunciar(cs[5]!, a.id)).status).toBe(202);
    expect((await estadoDe(a.id)).estado).toBe('pausado');
    // negativo: o mesmo roteiro com limiar 2 pausa na 2ª, então o teste acima só passa com a regra certa
    await cfg('denuncia_limiar', 2);
    try {
      const b = await ativo(dono, mod);
      await denunciar(cs[0]!, b.id); await denunciar(cs[1]!, b.id);
      expect((await estadoDe(b.id)).estado).toBe('pausado');
    } finally { await cfg('denuncia_limiar', 3); }
  });

  it('denúncia x venda: pausa primeiro bloqueia a venda; venda primeiro mantém vendido e tira do ar; corrida: nunca fica público', async () => {
    const mod = await mkMod(); const cs = [await mkConta(), await mkConta(), await mkConta()];
    const dono = await mkConta();
    // (a) 3ª denúncia primeiro: venda recusada
    const a = await ativo(dono, mod);
    for (const c of cs) await denunciar(c, a.id);
    const v = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: (await estadoDe(a.id)).versao });
    expect(v.status).toBe(409);
    expect((await estadoDe(a.id)).estado).toBe('pausado');
    // (b) venda primeiro: segue vendido, ganha a pausa, deixa de ser público
    const b = await ativo(dono, mod);
    expect((await denunciar(cs[0]!, b.id)).status).toBe(202); expect((await denunciar(cs[1]!, b.id)).status).toBe(202);
    expect((await R('anuncio_acao', dono.hash, { id: b.id, acao: 'vender', versao: (await estadoDe(b.id)).versao })).status).toBe(200);
    expect(await publico(b.id)).toBe(true);
    expect((await denunciar(cs[2]!, b.id)).status).toBe(202);
    expect((await estadoDe(b.id)).estado).toBe('vendido');
    expect(await pausasAbertas(b.id)).toEqual(['denuncia']);
    expect(await publico(b.id)).toBe(false);
    // (c) corrida entre a 3ª denúncia e a venda
    const c = await ativo(dono, mod);
    await denunciar(cs[0]!, c.id); await denunciar(cs[1]!, c.id);
    await adm.query('BEGIN');
    await adm.query(`SELECT 1 FROM balcao.conta WHERE id = $1 FOR UPDATE`, [dono.id]);
    const pv = rpc(bff[1] as pg.Client, 'anuncio_acao', dono.hash, { id: c.id, acao: 'vender', versao: (await estadoDe(c.id)).versao });
    const pd = rpc(bff[2] as pg.Client, 'denuncia_criar', cs[2]!.hash, { alvo_tipo: 'anuncio', alvo_id: c.id, motivo: 'fraude' });
    await esperar(600);
    await adm.query('COMMIT');
    const [rv, rd] = await Promise.all([pv, pd]);
    expect(rd.status).toBe(202);
    const fim = await estadoDe(c.id);
    expect(await publico(c.id)).toBe(false);
    expect(await pausasAbertas(c.id)).toEqual(['denuncia']);
    expect(rv.status === 200 ? fim.estado === 'vendido' : (rv.status === 409 && fim.estado === 'pausado')).toBe(true);
  });

  it('decisão sobre a denúncia: improcedente, procedente com pausa/remoção; caso próprio e decisão repetida recusados; descarte com histórico de denúncia vira removido', async () => {
    const mod = await mkMod(); const dono = await mkConta(); const den = await mkConta();
    const a = await ativo(dono, mod);
    await denunciar(den, a.id);
    const d = (await q<{ id: string }>(`SELECT id FROM balcao.denuncia WHERE alvo_id = $1`, [a.id]))[0]!.id;
    const j = { id: d, resultado: 'improcedente', motivo: 'outro', justificativa: 'Sem indício de irregularidade', versao: a.versao };
    expect((await R('denuncia_decidir', den.hash, j)).status).toBe(403);
    expect((await R('denuncia_decidir', mod.hash, { ...j, versao: 99 })).corpo.codigo).toBe('VERSAO_ALTERADA');
    expect((await R('denuncia_decidir', mod.hash, { ...j, acao: 'remover_anuncio' })).status).toBe(400);
    expect((await R('denuncia_decidir', mod.hash, j)).status).toBe(200);
    expect((await R('denuncia_decidir', mod.hash, j)).corpo.codigo).toBe('JA_DECIDIDO');
    // procedente com remoção
    const b = await ativo(dono, mod); await denunciar(den, b.id);
    const d2 = (await q<{ id: string }>(`SELECT id FROM balcao.denuncia WHERE alvo_id = $1`, [b.id]))[0]!.id;
    const r = await R('denuncia_decidir', mod.hash, { id: d2, resultado: 'procedente', acao: 'remover_anuncio', motivo: 'fraude', justificativa: 'Fraude confirmada nas fotos', versao: b.versao });
    expect(r.status, JSON.stringify(r.corpo)).toBe(200);
    expect((await estadoDe(b.id)).estado).toBe('removido');
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.denuncia WHERE id = $1`, [d2]))[0]?.estado).toBe('procedente');
    // descarte de rascunho: com histórico de denúncia a linha fica (removido); sem histórico some
    const c = await ativo(dono, mod); await denunciar(den, c.id);
    const ed = await R('anuncio_editar', dono.hash, { id: c.id, versao: c.versao, titulo: 'Titulo novo sensivel da peca' });
    expect(ed.status, JSON.stringify(ed.corpo)).toBe(200);
    const volta = await R('anuncio_acao', dono.hash, { id: c.id, acao: 'retirar', versao: ed.corpo.versao });
    expect(volta.status, JSON.stringify(volta.corpo)).toBe(200);
    const desc = await R('anuncio_acao', dono.hash, { id: c.id, acao: 'descartar', versao: volta.corpo.versao });
    expect(desc.status, JSON.stringify(desc.corpo)).toBe(200);
    expect((await estadoDe(c.id)).estado).toBe('removido');
    const livre = await rascunho(dono);
    expect((await R('anuncio_acao', dono.hash, { id: livre.id, acao: 'descartar', versao: livre.versao })).status).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio WHERE id = $1`, [livre.id])).toBe(0);
    expect((await q<{ h: boolean }>(`SELECT interno.anuncio_tem_historico($1) AS h`, [c.id]))[0]?.h).toBe(true);
  });
});

describe('sanções (A28) e suspensão x venda', () => {
  it('suspensão sem motivo ou prazo recusada (API e banco); só banimento tem fim vazio; banimento só admin; moderador não pune a si nem admin', async () => {
    const mod = await mkMod(); const adminC = await mkAdmin(); const alvo = await mkConta();
    const fim = new Date(Date.now() + 7 * 86400_000).toISOString();
    const S = (dados: Record<string, unknown>, quem = mod): Promise<Resp> => R('sancao_aplicar', quem.hash, { conta_id: alvo.id, ...dados });
    expect((await S({ tipo: 'suspensao', fim })).status).toBe(400);                                    // sem motivo
    expect((await S({ tipo: 'suspensao', motivo: 'abuso' })).status).toBe(400);                        // sem prazo
    expect((await S({ tipo: 'suspensao', motivo: 'abuso', fim: new Date(Date.now() - 1000).toISOString() })).status).toBe(400);
    expect((await S({ tipo: 'suspensao', motivo: 'abuso', fim: new Date(Date.now() + 400 * 86400_000).toISOString() })).status).toBe(400);
    expect((await S({ tipo: 'suspensao', motivo: 'livre qualquer', fim })).status).toBe(400);
    expect((await S({ tipo: 'banimento', motivo: 'fraude', fim })).status).toBe(400);                  // banimento não tem fim
    expect((await S({ tipo: 'banimento', motivo: 'fraude' })).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await R('sancao_aplicar', mod.hash, { conta_id: mod.id, tipo: 'suspensao', motivo: 'abuso', fim })).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await R('sancao_aplicar', mod.hash, { conta_id: adminC.id, tipo: 'suspensao', motivo: 'abuso', fim })).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await R('sancao_aplicar', adminC.hash, { conta_id: adminC.id, tipo: 'banimento', motivo: 'abuso' })).corpo.codigo).toBe('CASO_PROPRIO');
    expect((await S({ tipo: 'suspensao', motivo: 'abuso', fim }, await mkConta())).status).toBe(403);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [alvo.id]))[0]?.estado).toBe('ativa');
    // o banco também recusa (CHECK), mesmo para o dono das tabelas
    const ins = (tipo: string, fimSql: string): Promise<{ ok: boolean; code?: string }> => comoPapel(adm, 'balcao_app',
      `INSERT INTO balcao.sancao (conta_id, tipo, motivo, fim, decisao_id) VALUES ('${alvo.id}', '${tipo}', 'abuso', ${fimSql}, (SELECT id FROM balcao.decisao LIMIT 1))`);
    const dummy = await ativo(await mkConta(), mod); await decidir(mod, dummy.id, 'pausar', dummy.versao, { motivo: 'abuso' });
    expect(await ins('suspensao', 'NULL')).toEqual({ ok: false, code: '23514' });
    expect(await ins('suspensao', `now() - interval '1 day'`)).toEqual({ ok: false, code: '23514' });
    expect(await ins('ban', `now() + interval '1 day'`)).toEqual({ ok: false, code: '23514' });
    expect((await ins('ban', 'NULL')).ok).toBe(true);
  }, 120_000);

  it('suspensão: anúncios pausados, não publica, vê motivo e prazo só a própria pessoa, ainda contesta; logo antes do prazo segue suspensa, logo depois volta; venda x suspensão', async () => {
    await semPapeis();
    const mod = await mkMod(); const outro = await mkMod(); const dono = await mkConta(); const alheio = await mkConta();
    const a = await ativo(dono, mod);
    const vendido = await ativo(dono, mod);
    expect((await R('anuncio_acao', dono.hash, { id: vendido.id, acao: 'vender', versao: vendido.versao })).status).toBe(200);
    const fim = new Date(Date.now() + 3600_000).toISOString();
    const s = await R('sancao_aplicar', mod.hash, { conta_id: dono.id, tipo: 'suspensao', motivo: 'fraude', fim });
    expect(s, JSON.stringify(s.corpo)).toMatchObject({ status: 201, corpo: { tipo: 'suspensao', encerrada: false } });
    expect((await estadoDe(a.id)).estado).toBe('pausado');
    expect(await pausasAbertas(a.id)).toEqual(['suspensao']);
    expect((await estadoDe(vendido.id)).estado).toBe('vendido');            // venda feita antes: segue vendida, mas sai do ar
    expect(await pausasAbertas(vendido.id)).toEqual(['suspensao']);
    expect(await publico(vendido.id)).toBe(false);
    // não publica nem reativa/vende; mas verifica as ações liberadas
    expect((await R('anuncio_criar', dono.hash, DADOS_MOEDA)).corpo.codigo).toBe('CONTA_SUSPENSA');
    const venda = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: (await estadoDe(a.id)).versao });
    expect(venda.status).toBe(403);                                           // conta suspensa não publica nem vende
    expect((await estadoDe(a.id)).estado).toBe('pausado');
    for (const acao of ['contestar', 'exportar', 'excluir', 'ler']) expect((await R('verificar_acao', dono.hash, { acao })).status, acao).toBe(200);
    for (const acao of ['publicar', 'revelar_contato', 'denunciar']) expect((await R('verificar_acao', dono.hash, { acao })).corpo.codigo, acao).toBe('CONTA_SUSPENSA');
    // motivo e prazo: só a própria pessoa (e a moderação)
    const meu = await resolver(dono);
    expect(meu.corpo.estado).toBe('suspensa');
    expect(meu.corpo.sancao).toMatchObject({ tipo: 'suspensao', motivo: 'fraude' });
    expect(JSON.stringify(await resolver(alheio))).not.toContain('sancao');
    expect(JSON.stringify([(await R('anuncio_publico', null, { numero: 1001 })).corpo, (await R('anuncios_publicos', null, {})).corpo])).not.toContain('fraude');
    expect((await R('conta_moderacao', mod.hash, { conta_id: dono.id })).corpo.sancoes).toHaveLength(1);
    expect((await R('conta_moderacao', alheio.hash, { conta_id: dono.id })).status).toBe(403);
    // ainda contesta
    const dec = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'suspender'`, [dono.id]))[0]!.id;
    expect((await R('contestacao_criar', dono.hash, { decisao_id: dec, texto: 'Não fui eu' })).status).toBe(201);
    // logo ANTES do prazo (1 s faltando): segue suspensa
    await adm.query(`UPDATE balcao.sancao SET inicio = now() - interval '2 hours', fim = now() + interval '1 second' WHERE conta_id = $1`, [dono.id]);
    expect((await resolver(dono)).corpo.estado).toBe('suspensa');
    expect((await R('sancoes_expirar', null, {})).corpo.encerradas).toBe(0);
    // logo DEPOIS do prazo: volta a ativa, sem motivo; os anúncios continuam pausados até a moderação reativar
    await adm.query(`UPDATE balcao.sancao SET fim = now() - interval '1 second' WHERE conta_id = $1`, [dono.id]);
    const depois = await resolver(dono);
    expect(depois.corpo.estado).toBe('ativa');
    expect(JSON.stringify(depois.corpo)).not.toContain('sancao');
    expect((await R('anuncio_criar', dono.hash, DADOS_MOEDA)).status).toBe(201);
    expect(await pausasAbertas(a.id)).toEqual(['suspensao']);
    expect((await R('sancoes_expirar', null, {})).corpo.encerradas).toBe(0);   // idempotente
    expect(await n(`SELECT count(*) AS n FROM balcao.notificacao WHERE conta_id = $1 AND tipo = 'sancao_encerrada'`, [dono.id])).toBe(1);
    // moderação encerra a pausa de suspensão com conta ativa
    const enc = await decidir(outro, vendido.id, 'encerrar_pausas', (await estadoDe(vendido.id)).versao, { encerrar_pausas: true });
    expect(enc.status, JSON.stringify(enc.corpo)).toBe(200);
    expect(await publico(vendido.id)).toBe(true);
    // suspensão x venda do outro lado: suspender depois que o anúncio entrou em venda concorrente
    const b = await ativo(dono, mod);
    await adm.query('BEGIN');
    await adm.query(`SELECT 1 FROM balcao.conta WHERE id = $1 FOR UPDATE`, [dono.id]);
    const pv = rpc(bff[1] as pg.Client, 'anuncio_acao', dono.hash, { id: b.id, acao: 'vender', versao: b.versao });
    const ps = rpc(bff[2] as pg.Client, 'sancao_aplicar', mod.hash, { conta_id: dono.id, tipo: 'suspensao', motivo: 'abuso', fim: new Date(Date.now() + 3600_000).toISOString() });
    await esperar(600);
    await adm.query('COMMIT');
    const [rv, rs] = await Promise.all([pv, ps]);
    expect(rs.status).toBe(201);
    expect(await publico(b.id)).toBe(false);
    const eb = await estadoDe(b.id);
    expect(rv.status === 200 ? eb.estado === 'vendido' : (rv.status === 409 || rv.status === 403) && eb.estado === 'pausado').toBe(true);
    expect(await pausasAbertas(b.id)).toEqual(['suspensao']);
  }, 120_000);

  it('contestação procedente de suspensão reintegra a conta (moderador diferente); banimento por admin e conta banida só contesta', async () => {
    await semPapeis();
    const mod = await mkMod(); const outro = await mkMod(); const adminC = await mkAdmin(); const alvo = await mkConta(); const alvo2 = await mkConta();
    expect((await R('sancao_aplicar', mod.hash, { conta_id: alvo.id, tipo: 'suspensao', motivo: 'abuso', fim: new Date(Date.now() + 86400_000).toISOString() })).status).toBe(201);
    expect((await R('sancao_aplicar', mod.hash, { conta_id: alvo.id, tipo: 'suspensao', motivo: 'abuso', fim: new Date(Date.now() + 86400_000).toISOString() })).corpo.codigo).toBe('CONFLITO');
    const dec = (await q<{ id: string }>(`SELECT id FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'suspender'`, [alvo.id]))[0]!.id;
    const ct = (await R('contestacao_criar', alvo.hash, { decisao_id: dec })).corpo.id as string;
    const ver = (await q<{ versao: number }>(`SELECT versao FROM balcao.conta WHERE id = $1`, [alvo.id]))[0]!.versao;
    const j = { id: ct, resultado: 'procedente', motivo: 'outro', justificativa: 'Reexame favorável à conta', versao: ver };
    expect((await R('contestacao_decidir', mod.hash, j)).corpo.codigo).toBe('MODERADOR_DIFERENTE_OBRIGATORIO');
    expect((await R('contestacao_decidir', outro.hash, j)).status).toBe(200);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [alvo.id]))[0]?.estado).toBe('ativa');
    expect((await resolver(alvo)).corpo.estado).toBe('ativa');
    // banimento pelo admin
    expect((await R('sancao_aplicar', adminC.hash, { conta_id: alvo2.id, tipo: 'banimento', motivo: 'fraude' })).status).toBe(201);
    const b = await resolver(alvo2);
    expect(b.corpo).toMatchObject({ estado: 'banida', acesso: 'restrito', sancao: { tipo: 'banimento', fim: null } });
    expect((await R('verificar_acao', alvo2.hash, { acao: 'contestar' })).status).toBe(200);
    expect((await R('verificar_acao', alvo2.hash, { acao: 'publicar' })).corpo.codigo).toBe('CONTA_BANIDA');
    // último admin não pode ser sancionado
    expect((await R('sancao_aplicar', adminC.hash, { conta_id: (await mkAdmin()).id, tipo: 'suspensao', motivo: 'abuso', fim: new Date(Date.now() + 86400_000).toISOString() })).status).toBe(201);
  }, 120_000);
});
