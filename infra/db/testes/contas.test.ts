import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIR_MIGRACOES, executar, lerMigracoes } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, instantaneo, novoBanco, violacoes } from './suporte.ts';

/**
 * L2B1a: banco real, relógio avançado SÓ aqui (reescrevendo as datas gravadas, como administrador),
 * conexões reais como service_role (o papel do BFF) e barreiras por trava de aconselhamento.
 */
interface Corpo { codigo?: string; tentativa?: string; retry_after?: number; tentar_em?: string; [k: string]: unknown }
interface Resp { status: number; corpo: Corpo }

const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const ctxDe = (ip: string): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ip_hmac: ip });
const esperar = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let adm: pg.Client;
let m: pg.Client;
let trava: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let banco = '';
const c0 = (): pg.Client => bff[0] as pg.Client;

async function rpc(c: pg.Client, fn: string, sessao: string | null, dados: unknown, ctx: unknown = ctxDe(sha('ip-padrao'))): Promise<Resp> {
  const r = await c.query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctx), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
const api = (fn: string): string => `api.${fn}`;
const q = async <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows;

/** Avança o "relógio" do domínio: tudo o que foi gravado fica `intervalo` mais velho. */
async function envelhecer(intervalo: string): Promise<void> {
  await adm.query(`UPDATE balcao.limite_evento SET em = em - $1::interval, concluida_em = concluida_em - $1::interval`, [intervalo]);
  await adm.query(`UPDATE balcao.sessao SET criada_em = criada_em - $1::interval, usada_em = usada_em - $1::interval,
    reautenticada_em = reautenticada_em - $1::interval, expira_em = expira_em - $1::interval`, [intervalo]);
  await adm.query(`UPDATE balcao.cadastro_pendente SET criado_em = criado_em - $1::interval, expira_em = expira_em - $1::interval, trava_ate = trava_ate - $1::interval`, [intervalo]);
}
async function config(chave: string, valor: number): Promise<void> {
  await adm.query(`UPDATE balcao.config SET valor = to_jsonb($2::int) WHERE chave = $1`, [chave, valor]);
}

async function novaConta(estado = 'ativa'): Promise<string> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', $3)`, [id, sha(`mail-${id}`), estado]);
  return id;
}
async function sessaoDe(conta: string, c = c0()): Promise<string> {
  const h = sha(`tok-${uniq()}`);
  const r = await rpc(c, api('abrir_sessao'), null, { token_hash: h, auth_user_id: conta });
  expect(r.status).toBe(201);
  return h;
}
const reservarLogin = (c: pg.Client, conta: string, ip: string, fn = api('reservar_tentativa')): Promise<Resp> =>
  rpc(c, fn, null, { tipo: 'login', conta_chave: conta }, ctxDe(ip));
const concluir = (c: pg.Client, g: string, resultado: string, http?: number): Promise<Resp> =>
  rpc(c, api('concluir_tentativa'), null, { tentativa: g, resultado, ...(http === undefined ? {} : { http_status: http }) });
const tent = (r: Resp): string => r.corpo.tentativa as string;
const contaK = (): string => sha(`conta-${uniq()}`);
const ipK = (): string => sha(`ip-${uniq()}`);

async function contagem(acao: string, chave: string, estados = ['reservada', 'falha', 'registrada']): Promise<number> {
  return Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.limite_evento WHERE acao = $1 AND chave_hmac = $2 AND estado = ANY($3)`, [acao, chave, estados]))[0]?.n);
}
const parK = (conta: string, ip: string): string => sha(`par:${conta}:${ip}`);

/** Segura uma trava de aconselhamento (a mesma da função) até `esperando` conexões estarem bloqueadas nela; só então solta. */
async function comBarreira<T>(chaveTrava: string, esperando: number, disparar: () => Array<Promise<T>>, padrao = 'reservar_tentativa'): Promise<T[]> {
  await trava.query('SELECT pg_advisory_lock(pg_catalog.hashtextextended($1, 0))', [chaveTrava]);
  const ps = disparar();
  try {
    for (let i = 0; i < 400; i++) {
      const n = Number((await q<{ n: string }>(
        `SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND wait_event = 'advisory' AND query ILIKE $1`, [`%${padrao}%`]))[0]?.n);
      if (n >= esperando) break;
      await esperar(25);
      if (i === 399) throw new Error('barreira: as conexões não chegaram a bloquear');
    }
  } finally {
    await trava.query('SELECT pg_advisory_unlock(pg_catalog.hashtextextended($1, 0))', [chaveTrava]);
  }
  return Promise.all(ps);
}

// ---- cadastro ----
async function cadastroNovo(): Promise<{ email: string; id: string; authId: string; hash: string }> {
  const email = sha(`email-${uniq()}`);
  const r = await rpc(c0(), api('iniciar_cadastro'), null,
    { email_hmac: email, nome: 'Pessoa Ficticia', uf: 'SP', versao_termos: '1', versao_privacidade: '1', aceite: true, maioridade: true }, ctxDe(ipK()));
  expect(r.status).toBe(200);
  const id = r.corpo.cadastro_id as string;
  const authId = crypto.randomUUID();
  expect((await rpc(c0(), api('vincular_auth_cadastro'), null, { cadastro_id: id, auth_user_id: authId })).status).toBe(200);
  const hash = sha(`tokc-${uniq()}`);
  const s = await rpc(c0(), api('abrir_sessao_restrita'), null, { token_hash: hash, auth_user_id: authId });
  expect(s.status).toBe(201);
  expect(s.corpo.escopo).toBe('cadastro');
  return { email, id, authId, hash };
}
const dadosConclusao = { nome: 'Pessoa Ficticia', uf: 'SP', aceite: true, maioridade: true };
async function invarianteCadastro(): Promise<string[]> {
  return (await q<{ v: string }>(`SELECT 'cadastro ' || k.estado || ' com conta existente' AS v FROM balcao.cadastro_pendente k
    JOIN balcao.conta c ON c.id = k.auth_user_id WHERE k.estado IN ('expirando','limpo')
    UNION ALL SELECT 'cadastro concluido sem conta' FROM balcao.cadastro_pendente k WHERE k.estado = 'concluido' AND NOT EXISTS (SELECT 1 FROM balcao.conta c WHERE c.id = k.auth_user_id)`)).map((x) => x.v);
}

beforeAll(async () => {
  banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  const r = await executar(m);
  expect(r.aplicadas.map((n) => n.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  trava = await conectarAdmin(banco);
  const l = await abrirLogins(adm, banco, 'service_role', 60);
  bff = l.clientes;
  fecharBff = l.fechar;
});
afterAll(async () => {
  await fecharBff();
  await trava?.end().catch(() => {});
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

const TABELAS = ['config', 'conta', 'papel', 'sessao', 'cadastro_pendente', 'limite_evento'];
// 0111: tabelas novas (a conta_email pertence ao balcao_contato)
const TABELAS_0120 = ['anuncio', 'item', 'foto', 'anuncio_versao', 'preco_historico', 'pausa', 'decisao', 'anuncio_evento', 'evento_seguranca', 'idempotencia', 'denuncia', 'contestacao', 'sancao', 'notificacao', 'auditoria']; // 0120 + idempotencia (0121)
const TABELAS_0140 = ['favorito', 'interesse', 'bloqueio', 'negociacao', 'avaliacao', 'revelacao_contato'];
const TABELAS_0150 = ['parametro', 'exportacao', 'pedido_exclusao', 'outbox', 'cota', 'nonce_interno', 'backup_execucao', 'operacao', 'backup_diario_lido', 'pedido_dado_contato', 'uso_ia', 'sugestao_ia', 'conferencia_ia', 'wa_contato', 'wa_optin', 'wa_recebido', 'wa_sessao', 'wa_envio', 'wa_codigo', 'wa_codigo_falha', 'wa_conexao', 'alerta', 'alerta_entrega', 'fb_post', 'catalogo_dia', 'wa_robo_sessao', 'fb_vitrine', 'fb_comentario', 'fb_rotina', 'album_item', 'anuncio_indicio', 'numista_ref', 'numista_uso', 'mercado_ref', 'metal_cotacao', 'uso_aviso', 'lista_espera']; // 0150, 0160, 0161, 0170, 0190, 0240, 0300, 0400, 0430, 0460 e 0480
const TABELAS_0111 = ['conta_email', 'email_evento', 'texto_legal', 'consentimento', 'troca_email', 'canal', 'supressao', 'contato', ...TABELAS_0120, ...TABELAS_0140, ...TABELAS_0150]; // 0111, 0112, 0120, 0140, 0150 e 0160
const TODAS = [...TABELAS, ...TABELAS_0111];
const FUNCOES_API = [
  'abrir_sessao', 'abrir_sessao_restrita', 'concluir_cadastro', 'concluir_recuperacao', 'concluir_tentativa', 'encerrar_sessao',
  'iniciar_cadastro', 'iniciar_conclusao', 'marcar_cadastro_expirando', 'reautenticar_sessao', 'reservar_tentativa', 'resolver_sessao',
  'revogar_sessoes_da_conta', 'rotacionar_sessao', 'verificar_acao', 'vincular_auth_cadastro',
  // 0111
  'apagar_email_conta', 'caso_recuperacao', 'gravar_email_cifrado', 'reservar_email', 'revisao_cadastro', 'sessao_conta', 'versoes_vigentes',
  // 0112
  'canal_email_resultado', 'conta_atualizar', 'conta_ler', 'consentimento_registrar', 'consentimentos_listar', 'contato_definir', 'contato_remover',
  'email_troca_confirmar', 'email_troca_pedir', 'reservar_confirmacao', 'texto_vigente',
  // 0120
  'anuncio_criar', 'anuncio_editar', 'anuncio_preco', 'anuncio_acao', 'anuncio_dono', 'anuncios_dono', 'foto_reservar', 'foto_concluir', 'anuncios_publicos', 'anuncio_publico',
  // 0121
  'foto_apagar', 'fotos_apagar_listar', 'fotos_apagar_concluir', 'midia_conferir',
  // 0130
  'papel_conceder', 'papel_retirar', 'papeis_listar', 'auditoria_listar', 'moderacao_fila', 'moderacao_detalhe', 'moderacao_decidir', 'denuncia_criar', 'denuncia_decidir',
  'contestacao_criar', 'contestacao_decidir', 'decisoes_minhas', 'contestacoes_minhas', 'sancao_aplicar', 'sancao_encerrar', 'sancoes_expirar', 'sancoes_listar', 'conta_moderacao', 'notificacoes_listar', 'notificacoes_lidas',
  // 0140
  'favorito_definir', 'favoritos_listar', 'interesse_registrar', 'interesse_remover', 'interesses_listar', 'bloqueio_definir', 'bloqueios_listar',
  'contato_revelar', 'negociacao_confirmar', 'negociacoes_minhas', 'avaliacao_criar', 'perfil_reputacao',
  // 0150 e 0160
  'exportacao_criar', 'exportacao_ler', 'exclusao_pedir', 'exclusao_cancelar', 'outbox_enfileirar', 'outbox_reservar', 'outbox_concluir', 'outbox_falhar',
  'canal_definir', 'canal_checagem', 'cota_medir', 'cota_verificar', 'supressoes_exportadas', 'admin_saude', 'tick_interno',
  // 0161
  'nonce_usar',
  // 0170
  'backup_iniciar', 'backup_diario', 'backup_objetos', 'backup_foto_conferir', 'backup_concluir',
  // 0190
  'config_definir', 'dados_contato_pedir',
  // 0200
  'foto_recusar',
  // 0240
  'ia_reservar', 'ia_concluir', 'ia_conferir',
  // 0300
  'alertas_listar', 'alerta_criar', 'alerta_excluir', 'whatsapp_situacao', 'whatsapp_codigo', 'whatsapp_desvincular', 'whatsapp_admin', 'whatsapp_chip',
  'robo_receber', 'robo_responder', 'robo_vincular', 'robo_meus', 'robo_vendido', 'robo_alerta', 'robo_alertas', 'robo_reservar', 'robo_resultado', 'robo_estado',
  // 0400
  'referencia_preco', 'catalogo_hoje', 'catalogo_enfileirar', 'robo_catalogo', 'facebook_situacao', 'facebook_consentir', 'fb_reservar', 'fb_resultado',
  'facebook_admin', 'facebook_verificado',
  // 0430
  'robo_sessao_abrir', 'robo_sessao_fechar', 'robo_conversa',
  // 0460
  'fb_vitrine_reservar', 'fb_vitrine_resultado', 'fb_comentarios_reservar', 'fb_comentario_marcar', 'fb_comentario_resultado', 'fb_rotina_fim',
  'garimpo_publicos', 'anuncio_garimpo', 'album_listar', 'album_adicionar', 'album_remover', 'anuncio_indicio_ler', 'anuncio_indicio_mostrar',
  // 0470
  'admin_contas', 'admin_conta_dado',
  // 0480
  'numista_pendentes', 'numista_gravar',
  // 0510
  'metal_pendente', 'metal_gravar',
  // 0490
  'uso_medir', 'lista_espera_ler', 'lista_espera_marcar', 'admin_planos',
];
const PUBLICAS_LEITURA = ['anuncios_publicos', 'anuncio_publico'];

describe('estrutura e acesso: nenhum acesso direto pelos papéis da API', () => {
  it('política da seção 5 sem violações; tabelas com dono, RLS ligada e forçada e permissões mínimas', async () => {
    expect(await violacoes(adm)).toEqual([]);
    const t = await q<{ relname: string; dono: string; rls: boolean; forcada: boolean; acl: string }>(
      `SELECT c.relname, pg_get_userbyid(c.relowner) AS dono, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcada, c.relacl::text AS acl
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'balcao' AND c.relkind = 'r' ORDER BY 1`);
    expect(t.map((x) => x.relname)).toEqual([...TABELAS, ...TABELAS_0111].sort());
    for (const x of t) {
      expect([x.relname, x.dono, x.rls, x.forcada]).toEqual([x.relname, ['conta_email', 'contato'].includes(x.relname) ? 'balcao_contato' : x.relname === 'auditoria' ? 'balcao_auditor' : 'balcao_app', true, true]);
      expect(x.acl).not.toMatch(/service_role|anon|authenticated|(^|[{,])=/); // nada para PUBLIC nem para as três chaves
      expect(x.acl).toMatch(/balcao_backup=r\//);
    }
    const pol = await q<{ tablename: string; roles: string }>(`SELECT tablename, roles::text AS roles FROM pg_policies WHERE schemaname = 'balcao' ORDER BY 1, 2`);
    expect(pol.every((p) => !/anon|authenticated|service_role|public/.test(p.roles))).toBe(true);
    expect(pol).toHaveLength((TABELAS.length + TABELAS_0111.length) * 2 + 3); // + leitura_sel em anuncio, item e foto
  });

  it('as 107 RPCs (16 da 0110, 7 da 0111, 11 da 0112, 10 da 0120, 4 da 0121, 18 da 0130, 2 da 0131, 12 da 0140, 4 da 0150, 11 da 0160, 1 da 0161, 5 da 0170, 2 da 0190, 1 da 0200 e 3 da 0240): dono balcao_app (as 2 de leitura pública: balcao_leitura), SECURITY DEFINER, search_path vazio e EXECUTE só para service_role; interno fechado', async () => {
    const f = await q<{ esq: string; nome: string; definer: boolean; cfg: boolean; dono: string; sr: boolean; an: boolean; au: boolean; pub: boolean }>(
      `SELECT n.nspname AS esq, p.proname AS nome, p.prosecdef AS definer, p.proconfig @> ARRAY['search_path=""'] AS cfg, pg_get_userbyid(p.proowner) AS dono,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr, has_function_privilege('anon', p.oid, 'EXECUTE') AS an,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS au,
              EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS pub
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('api','interno') ORDER BY 1, 2`);
    const doApi = f.filter((x) => x.esq === 'api');
    expect(doApi.map((x) => x.nome).sort()).toEqual([...FUNCOES_API].sort());
    for (const x of doApi) {
      expect([x.nome, x.dono, x.definer, x.sr, x.an, x.au, x.pub]).toEqual([x.nome, PUBLICAS_LEITURA.includes(x.nome) ? 'balcao_leitura' : 'balcao_app', true, true, false, false, false]);
      expect(x.cfg).toBe(true);
    }
    for (const x of f.filter((y) => y.esq === 'interno')) {
      expect([x.nome, x.sr, x.an, x.au, x.pub]).toEqual([x.nome, false, false, false, false]);
      if (x.definer) expect(x.cfg).toBe(true);
    }
  });

  it('service_role (conexão real) não toca tabela nem função interna; anon/authenticated não chamam nada; ninguém assume balcao_app', async () => {
    // L8 (A39): TODAS as tabelas do schema, não só as da 0110
    for (const t of TODAS) {
      await expect(c0().query(`SELECT * FROM balcao.${t}`), t).rejects.toMatchObject({ code: '42501' });
      await expect(c0().query(`DELETE FROM balcao.${t}`), t).rejects.toMatchObject({ code: '42501' });
    }
    await expect(c0().query(`INSERT INTO balcao.papel (conta_id, papel) VALUES (gen_random_uuid(), 'admin')`)).rejects.toMatchObject({ code: '42501' });
    await expect(c0().query(`UPDATE balcao.sessao SET revogada_em = NULL`)).rejects.toMatchObject({ code: '42501' });
    await expect(c0().query(`UPDATE balcao.config SET valor = '1'`)).rejects.toMatchObject({ code: '42501' });
    await expect(c0().query(`SELECT interno.sessao_resolver('x', false, ARRAY['normal'])`)).rejects.toMatchObject({ code: '42501' });
    await expect(c0().query(`SELECT interno.cfg('login_limite_ip')`)).rejects.toMatchObject({ code: '42501' });
    await expect(c0().query(`SET ROLE balcao_app`)).rejects.toMatchObject({ code: '42501' });
    for (const papel of ['anon', 'authenticated']) {
      const r = await comoPapel(adm, papel, `SELECT api.resolver_sessao(NULL, '{"req_id":"req-12345678"}'::jsonb, '{}'::jsonb)`);
      expect(r).toEqual({ ok: false, code: '42501' });
      for (const t of TODAS) expect((await comoPapel(adm, papel, `SELECT * FROM balcao.${t}`)).ok, `${papel} ${t}`).toBe(false);
    }
    // Cada papel de serviço só enxerga o que é dele: contato cifrado (balcao_contato), auditoria (balcao_auditor), vitrine pública (balcao_leitura)
    const PROPRIAS: Record<string, string[]> = { balcao_contato: ['conta_email', 'contato'], balcao_auditor: ['auditoria'], balcao_leitura: ['anuncio', 'item', 'foto'] };
    for (const t of TODAS) {
      for (const outro of ['balcao_leitura', 'balcao_contato', 'balcao_auditor']) {
        if (PROPRIAS[outro]?.includes(t)) continue;
        expect(await comoPapel(adm, outro, `SELECT * FROM balcao.${t}`), `${outro} ${t}`).toEqual({ ok: false, code: '42501' });
      }
      expect((await comoPapel(adm, 'balcao_backup', `SELECT * FROM balcao.${t}`)).ok).toBe(true);
      expect(await comoPapel(adm, 'balcao_backup', `DELETE FROM balcao.${t}`)).toEqual({ ok: false, code: '42501' });
    }
    expect((await comoPapel(adm, 'balcao_app', 'TRUNCATE balcao.conta')).ok).toBe(false);
    expect((await comoPapel(adm, 'balcao_app', 'DELETE FROM balcao.conta')).ok).toBe(false);
  });
});

describe('configuração: chaves e valores fora do código, com faixas validadas', () => {
  it('valor fora da faixa, tipo errado ou chave desconhecida são recusados (23514)', async () => {
    const ruins: Array<[string, string]> = [
      ['login_limite_par', '0'], ['login_limite_par', '1001'], ['login_limite_ip', '-1'], ['login_limite_conta', '"10"'], ['login_limite_conta', '1.5'],
      ['login_janela_s', '59'], ['login_janela_s', '86401'], ['login_teto_min_par', 'null'], ['sessao_ociosa_dias', '91'], ['sessao_uso_min', '0'],
      ['cadastro_trava_s', '29'], ['reaut_validade_min', '121'], ['indef_retry_max_s', '601'], ['login_limite_ip', 'true'],
    ];
    for (const [k, v] of ruins) {
      const r = await comoPapel(adm, 'balcao_app', `UPDATE balcao.config SET valor = '${v}'::jsonb WHERE chave = '${k}'`);
      expect(r, `${k}=${v}`).toEqual({ ok: false, code: '23514' });
    }
    expect(await comoPapel(adm, 'balcao_app', `INSERT INTO balcao.config (chave, valor) VALUES ('chave_inventada', '5')`)).toEqual({ ok: false, code: '23514' });
    expect((await comoPapel(adm, 'balcao_app', `UPDATE balcao.config SET valor = '20'::jsonb WHERE chave = 'login_limite_par'`)).ok).toBe(true);
    const iniciais = await q<{ chave: string; valor: number }>(`SELECT chave, valor FROM balcao.config WHERE chave LIKE 'login%' ORDER BY 1`);
    expect(iniciais.find((x) => x.chave === 'login_limite_par')?.valor).toBe(10); // a transação do teste foi desfeita
  });

  it('os valores mandam: mudar login_limite_par em config muda o bloqueio, sem mexer no contrato (mesmos campos)', async () => {
    const conta = contaK(); const ip = ipK();
    await config('login_limite_par', 3);
    try {
      const rs: Resp[] = [];
      for (let i = 0; i < 4; i++) rs.push(await reservarLogin(c0(), conta, ip));
      expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 429]);
      expect(Object.keys(rs[3]?.corpo ?? {}).sort()).toEqual(['codigo', 'retry_after', 'tentar_em']);
      expect(rs[3]?.corpo.codigo).toBe('LIMITE_ATINGIDO');
    } finally {
      await config('login_limite_par', 10);
    }
  });
});

describe('C12: três chaves (par 10, conta 30, IP 50), cada uma provada sem que outra a esconda', () => {
  /** Cenário 1: uma conta, 11 IPs, 3 tentativas por IP (33). Devolve quantas passaram e quantas foram barradas. */
  async function cenarioConta(fn: string, simultaneo: boolean): Promise<{ ok: number; barradas: number; conta: string; ips: string[] }> {
    const conta = contaK();
    const ips = Array.from({ length: 11 }, ipK);
    const chamadas = ips.flatMap((ip) => [0, 1, 2].map(() => ip));
    let rs: Resp[];
    if (simultaneo) {
      const ps = (): Array<Promise<Resp>> => chamadas.map((ip, i) => reservarLogin(bff[i] as pg.Client, conta, ip, fn));
      rs = fn === api('reservar_tentativa') ? await comBarreira(`login_conta:${conta}`, 33, ps) : await Promise.all(ps());
    } else {
      rs = [];
      for (const ip of chamadas) {
        const r = await reservarLogin(c0(), conta, ip, fn);
        if (r.status === 200) await concluir(c0(), tent(r), 'falha', 401);
        rs.push(r);
      }
    }
    return { ok: rs.filter((r) => r.status === 200).length, barradas: rs.filter((r) => r.status === 429).length, conta, ips };
  }

  it('conta: 11 IPs x 3 erros: as 30 primeiras passam e as 3 últimas recebem 429; nenhum par nem IP chega ao limite', async () => {
    const x = await cenarioConta(api('reservar_tentativa'), false);
    expect([x.ok, x.barradas]).toEqual([30, 3]);
    expect(await contagem('login_conta', x.conta, ['falha'])).toBe(30);
    for (const ip of x.ips) {
      expect(await contagem('login_par', parK(x.conta, ip))).toBeLessThanOrEqual(3);
      expect(await contagem('login_ip', ip)).toBeLessThanOrEqual(3);
    }
  });

  it('conta, 33 simultâneas (barreira: as 33 bloqueadas na mesma trava): exatamente 30 passam e 3 recebem 429', async () => {
    const x = await cenarioConta(api('reservar_tentativa'), true);
    expect([x.ok, x.barradas]).toEqual([30, 3]);
    expect(await contagem('login_conta', x.conta, ['reservada'])).toBe(30); // reservas em andamento ocupam vaga
  });

  /** Cenário 2: 51 contas, 1 erro em cada, mesmo IP. `existentes` mistura contas com e sem registro. */
  async function cenarioIp(fn: string, simultaneo: boolean): Promise<{ rs: Resp[]; ip: string }> {
    const ip = ipK();
    const contas: string[] = [];
    for (let i = 0; i < 51; i++) {
      if (i % 2 === 0) { const id = await novaConta(); contas.push(sha(`email-de-${id}`)); } else contas.push(contaK());
    }
    let rs: Resp[];
    if (simultaneo && fn === api('reservar_tentativa')) {
      rs = await comBarreira(`login_ip:${ip}`, 51, () => contas.map((c, i) => reservarLogin(bff[i] as pg.Client, c, ip, fn)));
    } else if (simultaneo) {
      rs = await Promise.all(contas.map((c, i) => reservarLogin(bff[i] as pg.Client, c, ip, fn)));
    } else {
      rs = [];
      for (const c of contas) {
        const r = await reservarLogin(c0(), c, ip, fn);
        if (r.status === 200) await concluir(c0(), tent(r), 'falha', 401);
        rs.push(r);
      }
    }
    return { rs, ip };
  }

  it('IP: 51 contas (existentes e inexistentes), 1 erro em cada: 50 passam e 1 recebe 429, sequencial e simultâneo, com a mesma resposta', async () => {
    for (const simultaneo of [false, true]) {
      const { rs, ip } = await cenarioIp(api('reservar_tentativa'), simultaneo);
      expect(rs.filter((r) => r.status === 200)).toHaveLength(50);
      const barradas = rs.filter((r) => r.status === 429);
      expect(barradas).toHaveLength(1);
      expect(await contagem('login_ip', ip)).toBe(50);
      // mesma forma para conta existente e inexistente: nada revela o cadastro
      expect(new Set(rs.filter((r) => r.status === 200).map((r) => Object.keys(r.corpo).join()))).toEqual(new Set(['tentativa']));
    }
  });

  /** Cenário 3: 11 reservas simultâneas no mesmo par. */
  async function cenarioPar(fn: string): Promise<{ rs: Resp[]; conta: string; ip: string }> {
    const conta = contaK(); const ip = ipK();
    const ps = (): Array<Promise<Resp>> => Array.from({ length: 11 }, (_, i) => reservarLogin(bff[i] as pg.Client, conta, ip, fn));
    const rs = fn === api('reservar_tentativa') ? await comBarreira(`login_ip:${ip}`, 11, ps) : await Promise.all(ps());
    return { rs, conta, ip };
  }

  it('par: 11 simultâneas no mesmo par: 10 passam e 1 recebe 429 (barreira); depois a senha certa é barrada ali e aceita em outro IP', async () => {
    const { rs, conta, ip } = await cenarioPar(api('reservar_tentativa'));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(10);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(1);
    for (const r of rs) if (r.status === 200) await concluir(c0(), tent(r), 'falha', 401);
    // senha certa no mesmo IP: bloqueada antes de chamar o Auth (nem reserva existe)
    const antes = Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.limite_evento'))[0]?.n);
    const bloqueada = await reservarLogin(c0(), conta, ip);
    expect(bloqueada.status).toBe(429);
    expect(Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.limite_evento'))[0]?.n)).toBe(antes); // 429 não cria reserva
    // outro IP: a conta ainda tem vaga (10 < 30) e a senha certa entra
    const outro = await reservarLogin(c0(), conta, ipK());
    expect(outro.status).toBe(200);
    const id = await novaConta();
    const s = await rpc(c0(), api('abrir_sessao'), null, { token_hash: sha(uniq()), auth_user_id: id, tentativa: tent(outro) });
    expect(s.status).toBe(201);
  });

  it('rede compartilhada: 10 erros de outras contas no mesmo IP não impedem quem acerta a senha', async () => {
    const ip = ipK();
    for (let i = 0; i < 10; i++) { const r = await reservarLogin(c0(), contaK(), ip); await concluir(c0(), tent(r), 'falha', 401); }
    const conta = await novaConta();
    const r = await reservarLogin(c0(), sha(`email-de-${conta}`), ip);
    expect(r.status).toBe(200);
    const s = await rpc(c0(), api('abrir_sessao'), null, { token_hash: sha(uniq()), auth_user_id: conta, tentativa: tent(r) });
    expect(s.status).toBe(201);
    expect(await contagem('login_ip', ip)).toBe(10); // a própria reserva foi estornada
  });

  describe('negativos: se uma chave for desligada, o teste dela FALHA (mutação da função real)', () => {
    const NEG = 'teste_neg';
    async function variante(nome: string, trocas: Array<[string | RegExp, string]>): Promise<string> {
      const def = (await q<{ d: string }>(`SELECT pg_get_functiondef('api.reservar_tentativa(text,jsonb,jsonb)'::regprocedure) AS d`))[0]?.d ?? '';
      let novo = def.replace('FUNCTION api.reservar_tentativa(', `FUNCTION ${NEG}.${nome}(`);
      for (const [de, para] of trocas) {
        const antes = novo;
        novo = novo.replace(de, para);
        expect(novo, `a troca ${String(de)} não encontrou o alvo`).not.toBe(antes);
      }
      await adm.query(`CREATE SCHEMA IF NOT EXISTS ${NEG}`);
      await adm.query(novo);
      await adm.query(`GRANT USAGE ON SCHEMA ${NEG} TO service_role`);
      await adm.query(`GRANT EXECUTE ON FUNCTION ${NEG}.${nome}(text, jsonb, jsonb) TO service_role`);
      return `${NEG}.${nome}`;
    }
    const SEM_LIMITE = (chave: string): [string, string] => [`interno.cfg('${chave}')`, '1000000'];
    const SEM_TRAVA: [string, string] = [
      "PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_acoes[i] || ':' || v_chaves[i], 0));", 'PERFORM pg_catalog.pg_sleep(0);'];
    const ATRASO: [string, string] = ['-- PONTO_INSERCAO', 'PERFORM pg_catalog.pg_sleep(0.4);'];

    it('sem o limite da CONTA: o cenário de 33 deixa passar mais de 30', async () => {
      const fn = await variante('sem_conta', [SEM_LIMITE('login_limite_conta')]);
      const x = await cenarioConta(fn, false);
      expect(x.ok).toBeGreaterThan(30);
    });
    it('sem o limite do IP: o cenário de 51 contas deixa passar mais de 50', async () => {
      const fn = await variante('sem_ip', [SEM_LIMITE('login_limite_ip')]);
      const { rs } = await cenarioIp(fn, false);
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThan(50);
    });
    it('sem o limite do PAR: o cenário de 11 deixa passar mais de 10', async () => {
      const fn = await variante('sem_par', [SEM_LIMITE('login_limite_par')]);
      const { rs } = await cenarioPar(fn);
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThan(10);
    });
    it('sem a TRAVA (com atraso entre conferir e gravar): a corrida estoura o limite do par, o que a função real não faz', async () => {
      const fn = await variante('sem_trava', [SEM_TRAVA, ATRASO]);
      const { rs } = await cenarioPar(fn);
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThan(10);
      // a função real, com a mesma rajada, continua em 10 (já provado acima); aqui só confere que a rajada é a mesma
      expect(rs).toHaveLength(11);
    });
  });
});

describe('estorno, indefinido, janela, Retry-After e recuperação', () => {
  it('sucesso estorna só a PRÓPRIA reserva; falhas anteriores e reservas de outros ficam; repetir a conclusão não muda nada', async () => {
    const conta = contaK(); const ip = ipK();
    for (let i = 0; i < 4; i++) { const r = await reservarLogin(c0(), conta, ip); await concluir(c0(), tent(r), 'falha', 401); }
    const aberta = await reservarLogin(c0(), conta, ip);          // outra reserva em andamento
    const minha = await reservarLogin(c0(), conta, ip);
    expect(await contagem('login_par', parK(conta, ip))).toBe(6);
    const s1 = await concluir(c0(), tent(minha), 'sucesso');
    expect(s1.corpo).toMatchObject({ aplicada: true, resultado: 'estornada' });
    expect(await contagem('login_par', parK(conta, ip))).toBe(5);
    expect(await contagem('login_conta', conta, ['falha'])).toBe(4);
    expect(await contagem('login_ip', ip, ['falha'])).toBe(4);
    expect(await contagem('login_conta', conta, ['reservada'])).toBe(1);
    expect((await concluir(c0(), tent(minha), 'sucesso')).corpo.aplicada).toBe(false);   // idempotente
    expect((await concluir(c0(), tent(minha), 'falha', 401)).corpo.aplicada).toBe(false); // não vira falha depois
    expect((await q<{ estado: string }>(`SELECT DISTINCT estado FROM balcao.limite_evento WHERE grupo = $1`, [tent(minha)])).map((x) => x.estado)).toEqual(['estornada']);
    expect(aberta.status).toBe(200);
    expect((await concluir(c0(), crypto.randomUUID(), 'falha', 401)).status).toBe(404);
  });

  it('só 4xx exceto 429 conta; 429, 5xx, timeout e erro de logout são indefinidos e não contam nos 15 min', async () => {
    const ip = ipK();
    const casos: Array<[string, number | undefined, string]> = [
      ['falha', 401, 'falha'], ['falha', 400, 'falha'], ['falha', 429, 'indefinido'], ['falha', 500, 'indefinido'], ['falha', 503, 'indefinido'],
      ['indefinido', 502, 'indefinido'], ['timeout', undefined, 'indefinido'], ['erro_logout', undefined, 'indefinido'], ['falha', 200, 'indefinido'],
    ];
    for (const [res, http, esperado] of casos) {
      const r = await reservarLogin(c0(), contaK(), ip);
      expect((await concluir(c0(), tent(r), res, http)).corpo.resultado, `${res} ${String(http)}`).toBe(esperado);
    }
    expect((await rpc(c0(), api('concluir_tentativa'), null, { tentativa: crypto.randomUUID(), resultado: 'qualquer' })).status).toBe(400);
  });

  it('teto de indefinidos: 5 por par e 20 por IP por minuto; o seguinte dá 503 sem reservar; 1 min depois a senha certa entra; falhas não são apagadas', async () => {
    const conta = contaK(); const ip = ipK();
    for (let i = 0; i < 3; i++) { const r = await reservarLogin(c0(), conta, ip); await concluir(c0(), tent(r), 'falha', 401); }
    for (let i = 0; i < 5; i++) { const r = await reservarLogin(c0(), conta, ip); expect(r.status).toBe(200); await concluir(c0(), tent(r), i % 2 ? 'timeout' : 'falha', i % 2 ? undefined : 503); }
    const n0 = Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.limite_evento'))[0]?.n);
    const cheio = await reservarLogin(c0(), conta, ip);
    expect(cheio.status).toBe(503);
    expect(cheio.corpo.codigo).toBe('INDISPONIVEL');
    expect(cheio.corpo.retry_after).toBeGreaterThanOrEqual(1);
    expect(cheio.corpo.retry_after).toBeLessThanOrEqual(60);
    expect(Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.limite_evento'))[0]?.n)).toBe(n0); // sem reserva
    expect(await contagem('login_conta', conta, ['falha'])).toBe(3); // alternar erros e indefinidos não apaga falhas
    // outro par no mesmo IP ainda passa; mesmo par em outro IP também (o teto do par é por par)
    expect((await reservarLogin(c0(), conta, ipK())).status).toBe(200);
    await envelhecer('61 seconds');
    const volta = await reservarLogin(c0(), conta, ip);
    expect(volta.status).toBe(200);
    expect((await rpc(c0(), api('abrir_sessao'), null, { token_hash: sha(uniq()), auth_user_id: await novaConta(), tentativa: tent(volta) })).status).toBe(201);
    // IP: 20 indefinidos em 20 pares diferentes; o 21º dá 503
    const ip2 = ipK();
    for (let i = 0; i < 20; i++) { const r = await reservarLogin(c0(), contaK(), ip2); await concluir(c0(), tent(r), 'indefinido', 503); }
    expect((await reservarLogin(c0(), contaK(), ip2)).status).toBe(503);
    expect(await contagem('login_ip', ip2)).toBe(0); // indefinidos não contam nos 15 min
  });

  it('BFF que cai com a reserva aberta: ela continua contando como falha até vencer a janela de 15 min', async () => {
    const conta = contaK(); const ip = ipK();
    for (let i = 0; i < 10; i++) expect((await reservarLogin(c0(), conta, ip)).status).toBe(200); // nunca concluídas
    expect((await reservarLogin(c0(), conta, ip)).status).toBe(429);
    await envelhecer('14 minutes');
    expect((await reservarLogin(c0(), conta, ip)).status).toBe(429);
    await envelhecer('61 seconds');
    expect((await reservarLogin(c0(), conta, ip)).status).toBe(200);
  });

  it('janela móvel e Retry-After: 429 não prolonga o bloqueio nem cria linhas; o tempo indicado é o da vaga', async () => {
    const conta = contaK(); const ip = ipK();
    for (let i = 0; i < 10; i++) { const r = await reservarLogin(c0(), conta, ip); await concluir(c0(), tent(r), 'falha', 401); }
    await envelhecer('5 minutes');
    const total = Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.limite_evento'))[0]?.n);
    const a = await reservarLogin(c0(), conta, ip);
    expect(a.status).toBe(429);
    expect(a.corpo.retry_after).toBeGreaterThan(590);
    expect(a.corpo.retry_after).toBeLessThanOrEqual(600);
    for (let i = 0; i < 5; i++) expect((await reservarLogin(c0(), conta, ip)).status).toBe(429);
    expect(Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.limite_evento'))[0]?.n)).toBe(total);
    const b = await reservarLogin(c0(), conta, ip);
    expect(b.corpo.retry_after as number).toBeLessThanOrEqual(a.corpo.retry_after as number);
    expect(Date.parse(b.corpo.tentar_em as string)).toBeGreaterThan(Date.now());
    await envelhecer('601 seconds');
    expect((await reservarLogin(c0(), conta, ip)).status).toBe(200);
  });

  it('Retry-After é o maior tempo entre as chaves bloqueadas (todas precisam ter vaga)', async () => {
    await config('login_limite_ip', 1); await config('login_limite_conta', 1);
    try {
      const x = contaK(); const y = contaK(); const i1 = ipK(); const i2 = ipK();
      await reservarLogin(c0(), x, i1); await envelhecer('10 minutes');   // conta x e IP i1 livres em +5 min
      await reservarLogin(c0(), y, i2); await envelhecer('2 minutes');    // IP i2 livre em +13 min; conta y em +13
      const r = await reservarLogin(c0(), x, i2);                           // conta x (+3 min) e IP i2 (+13 min) bloqueados
      expect(r.status).toBe(429);
      expect(r.corpo.retry_after).toBeGreaterThan(13 * 60 - 15);
      expect(r.corpo.retry_after).toBeLessThanOrEqual(13 * 60);
    } finally {
      await config('login_limite_ip', 50); await config('login_limite_conta', 30);
    }
  });

  it('concluir_recuperacao zera as falhas da conta e do par atual, nunca as do IP nem do mesmo e-mail em outro IP', async () => {
    const id = await novaConta(); const conta = sha(`email-de-${id}`);
    const ipA = ipK(); const ipB = ipK();
    for (let i = 0; i < 10; i++) { const r = await reservarLogin(c0(), conta, ipA); await concluir(c0(), tent(r), 'falha', 401); }
    for (let i = 0; i < 5; i++) { const r = await reservarLogin(c0(), conta, ipB); await concluir(c0(), tent(r), 'falha', 401); }
    const aberta = await reservarLogin(c0(), conta, ipB);
    expect((await reservarLogin(c0(), conta, ipA)).status).toBe(429);
    const hr = sha(uniq());
    const sr = await rpc(c0(), api('abrir_sessao_restrita'), null, { token_hash: hr, auth_user_id: id });
    expect(sr.corpo.escopo).toBe('recuperacao');
    const normal = await sessaoDe(id);
    // sessão normal não serve para concluir recuperação
    expect((await rpc(c0(), api('concluir_recuperacao'), normal, { conta_chave: conta }, ctxDe(ipA))).status).toBe(401);
    const ipAntes = await contagem('login_ip', ipA, ['falha']);
    const r = await rpc(c0(), api('concluir_recuperacao'), hr, { conta_chave: conta }, ctxDe(ipA));
    expect(r.status).toBe(200);
    expect(await contagem('login_conta', conta, ['falha'])).toBe(0);
    expect(await contagem('login_par', parK(conta, ipA), ['falha'])).toBe(0);
    expect(await contagem('login_par', parK(conta, ipB), ['falha'])).toBe(5); // par de outro IP: não é o "atual"
    expect(await contagem('login_ip', ipA, ['falha'])).toBe(ipAntes);          // o IP nunca é zerado
    expect(ipAntes).toBe(10);
    expect(aberta.status).toBe(200);
    expect((await reservarLogin(c0(), conta, ipA)).status).toBe(200);          // a conta volta a entrar, no mesmo IP
  });

  it('(complemento) o par de OUTRO IP e todo o IP continuam como estavam', async () => {
    const id = await novaConta(); const conta = sha(`email-de-${id}`);
    const ipA = ipK(); const ipB = ipK();
    for (let i = 0; i < 4; i++) { const r = await reservarLogin(c0(), conta, ipA); await concluir(c0(), tent(r), 'falha', 401); }
    for (let i = 0; i < 3; i++) { const r = await reservarLogin(c0(), conta, ipB); await concluir(c0(), tent(r), 'falha', 401); }
    for (let i = 0; i < 6; i++) { const r = await reservarLogin(c0(), contaK(), ipA); await concluir(c0(), tent(r), 'falha', 401); } // outras contas, mesmo IP
    const aberta = await reservarLogin(c0(), conta, ipA);
    const hr = sha(uniq());
    await rpc(c0(), api('abrir_sessao_restrita'), null, { token_hash: hr, auth_user_id: id });
    const outra = await sessaoDe(id);
    const r = await rpc(c0(), api('concluir_recuperacao'), hr, { conta_chave: conta }, ctxDe(ipA));
    expect(r.corpo).toMatchObject({ zeradas: 7 + 4 });   // 7 da conta (4+3) + 4 do par A
    expect(await contagem('login_ip', ipA, ['falha'])).toBe(4 + 6);       // IP intacto
    expect(await contagem('login_par', parK(conta, ipB), ['falha'])).toBe(3); // par de outro IP intacto
    expect(await contagem('login_par', parK(conta, ipA), ['reservada'])).toBe(1); // em andamento não é zerada
    expect(aberta.status).toBe(200);
    // todas as sessões da conta foram revogadas (senha nova), inclusive a restrita
    expect((await rpc(c0(), api('resolver_sessao'), outra, {})).status).toBe(401);
    expect((await rpc(c0(), api('resolver_sessao'), hr, {})).status).toBe(401);
  });
});

describe('reautenticação: contador próprio, mesma pessoa, token novo', () => {
  it('10 falhas por conta bloqueiam só a reautenticação (11ª = 429); o login da conta e o das outras não são afetados, e vice-versa', async () => {
    const id = await novaConta(); const sess = await sessaoDe(id);
    const reaut = (): Promise<Resp> => rpc(c0(), api('reservar_tentativa'), sess, { tipo: 'reautenticacao' }, ctxDe(ipK()));
    for (let i = 0; i < 10; i++) { const r = await reaut(); expect(r.status).toBe(200); await concluir(c0(), tent(r), 'falha', 401); }
    expect((await reaut()).status).toBe(429);
    expect((await reservarLogin(c0(), sha(`email-de-${id}`), ipK())).status).toBe(200);   // login livre
    // falhas de login não contam na reautenticação
    const id2 = await novaConta(); const sess2 = await sessaoDe(id2); const ip = ipK(); const ck = sha(`email-de-${id2}`);
    for (let i = 0; i < 10; i++) { const r = await reservarLogin(c0(), ck, ip); await concluir(c0(), tent(r), 'falha', 401); }
    expect((await reservarLogin(c0(), ck, ip)).status).toBe(429);
    expect((await rpc(c0(), api('reservar_tentativa'), sess2, { tipo: 'reautenticacao' }, ctxDe(ip))).status).toBe(200);
    // sem sessão válida não há reserva
    expect((await rpc(c0(), api('reservar_tentativa'), sha('nao-existe'), { tipo: 'reautenticacao' })).status).toBe(401);
  });

  it('teto de 5 indefinidos por conta na reautenticação: o 6º dá 503 sem reservar', async () => {
    const id = await novaConta(); const sess = await sessaoDe(id);
    const reaut = (): Promise<Resp> => rpc(c0(), api('reservar_tentativa'), sess, { tipo: 'reautenticacao' }, ctxDe(ipK()));
    for (let i = 0; i < 5; i++) { const r = await reaut(); await concluir(c0(), tent(r), 'timeout'); }
    const r = await reaut();
    expect(r.status).toBe(503);
    expect(r.corpo.retry_after as number).toBeLessThanOrEqual(60);
  });

  it('mesma pessoa: id do Auth igual ao da sessão rotaciona o token (criação e vencimento intactos) e vale 10 min; diferente conta como falha e não reautentica', async () => {
    const id = await novaConta(); const sess = await sessaoDe(id);
    const antes = (await q<{ criada_em: Date; expira_em: Date }>(`SELECT criada_em, expira_em FROM balcao.sessao WHERE token_hash = $1`, [sess]))[0];
    // pessoa diferente
    const r1 = await rpc(c0(), api('reservar_tentativa'), sess, { tipo: 'reautenticacao' });
    const errado = await rpc(c0(), api('reautenticar_sessao'), sess, { tentativa: tent(r1), auth_user_id: crypto.randomUUID(), novo_hash: sha(uniq()) });
    expect([errado.status, errado.corpo.codigo]).toEqual([401, 'CREDENCIAL_INVALIDA']);
    expect(await contagem('reaut_conta', sha(`reaut:${id}`), ['falha'])).toBe(1);
    expect((await rpc(c0(), api('verificar_acao'), sess, { acao: 'excluir', reautenticacao: true })).corpo.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    // reserva de outra conta não serve
    const outra = await sessaoDe(await novaConta());
    const alheia = await rpc(c0(), api('reservar_tentativa'), outra, { tipo: 'reautenticacao' });
    expect((await rpc(c0(), api('reautenticar_sessao'), sess, { tentativa: tent(alheia), auth_user_id: id, novo_hash: sha(uniq()) })).status).toBe(404);
    // mesma pessoa
    const r2 = await rpc(c0(), api('reservar_tentativa'), sess, { tipo: 'reautenticacao' });
    const novo = sha(uniq());
    const ok = await rpc(c0(), api('reautenticar_sessao'), sess, { tentativa: tent(r2), auth_user_id: id, novo_hash: novo });
    expect(ok.status).toBe(200);
    expect((await rpc(c0(), api('resolver_sessao'), sess, {})).status).toBe(401); // token anterior revogado
    const nova = await rpc(c0(), api('resolver_sessao'), novo, {});
    expect(nova.status).toBe(200);
    expect(nova.corpo.reautenticado_ate).toBeTruthy();
    const dep = (await q<{ criada_em: Date; expira_em: Date }>(`SELECT criada_em, expira_em FROM balcao.sessao WHERE token_hash = $1`, [novo]))[0];
    expect([dep?.criada_em, dep?.expira_em]).toEqual([antes?.criada_em, antes?.expira_em]);
    expect(await contagem('reaut_conta', sha(`reaut:${id}`), ['falha'])).toBe(1); // a própria reserva foi estornada
    expect((await rpc(c0(), api('verificar_acao'), novo, { acao: 'excluir', reautenticacao: true })).status).toBe(200);
    await adm.query(`UPDATE balcao.sessao SET reautenticada_em = reautenticada_em - interval '11 minutes' WHERE token_hash = $1`, [novo]);
    expect((await rpc(c0(), api('verificar_acao'), novo, { acao: 'excluir', reautenticacao: true })).corpo.codigo).toBe('REAUTENTICACAO_NECESSARIA');
  });

  it('falha do logout do Auth: encerrar_sessao revoga a anterior e a sessão nova nunca abre; repetir é seguro', async () => {
    const id = await novaConta(); const sess = await sessaoDe(id);
    const r = await rpc(c0(), api('reservar_tentativa'), sess, { tipo: 'reautenticacao' });
    expect((await concluir(c0(), tent(r), 'erro_logout')).corpo.resultado).toBe('indefinido');
    const e = await rpc(c0(), api('encerrar_sessao'), sess, { motivo: 'reautenticacao_incompleta' });
    expect(e.corpo.revogada).toBe(true);
    expect((await rpc(c0(), api('encerrar_sessao'), sess, { motivo: 'reautenticacao_incompleta' })).corpo.revogada).toBe(false);
    expect((await q<{ motivo_revogacao: string }>(`SELECT motivo_revogacao FROM balcao.sessao WHERE token_hash = $1`, [sess]))[0]?.motivo_revogacao).toBe('reautenticacao_incompleta');
    expect((await rpc(c0(), api('resolver_sessao'), sess, {})).status).toBe(401);
    expect((await rpc(c0(), api('encerrar_sessao'), sess, { motivo: 'inventado' })).status).toBe(400);
    expect(await q(`SELECT 1 FROM balcao.sessao WHERE conta_id = $1 AND revogada_em IS NULL`, [id])).toHaveLength(0);
  });
});

describe('sessões: validade, uso, rotação e revogação', () => {
  it('guarda só o hash SHA-256; token novo a cada login; revoga a anterior só se for da mesma conta; entrada inválida recusada', async () => {
    const id = await novaConta(); const outro = await novaConta();
    const a = await sessaoDe(id);
    const sOutro = await sessaoDe(outro);
    const b = sha(uniq());
    expect((await rpc(c0(), api('abrir_sessao'), a, { token_hash: b, auth_user_id: id })).status).toBe(201);
    expect((await rpc(c0(), api('resolver_sessao'), a, {})).status).toBe(401);
    expect((await rpc(c0(), api('resolver_sessao'), b, {})).status).toBe(200);
    // sessão de OUTRA conta enviada como "anterior" não é revogada
    expect((await rpc(c0(), api('abrir_sessao'), sOutro, { token_hash: sha(uniq()), auth_user_id: id })).status).toBe(201);
    expect((await rpc(c0(), api('resolver_sessao'), sOutro, {})).status).toBe(200);
    expect((await rpc(c0(), api('abrir_sessao'), null, { token_hash: b, auth_user_id: id })).status).toBe(409); // hash repetido
    for (const ruim of ['curto', 'G'.repeat(64), sha('x').toUpperCase()]) {
      expect((await rpc(c0(), api('abrir_sessao'), null, { token_hash: ruim, auth_user_id: id })).status).toBe(400);
    }
    expect((await rpc(c0(), api('abrir_sessao'), null, { token_hash: sha(uniq()), auth_user_id: 'nao-uuid' })).status).toBe(400);
    expect((await rpc(c0(), api('abrir_sessao'), null, { token_hash: sha(uniq()), auth_user_id: crypto.randomUUID() })).corpo.codigo).toBe('CREDENCIAL_INVALIDA');
    expect((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.sessao WHERE token_hash !~ '^[0-9a-f]{64}$'`))[0]?.n).toBe('0');
  });

  it('validade: 7 dias sem uso e 30 no total; uso gravado no máximo a cada 10 min; sem rotação o prazo total não se estende', async () => {
    const id = await novaConta();
    const s = await sessaoDe(id);
    const uso = async (): Promise<number> => ((await q<{ u: Date }>(`SELECT usada_em AS u FROM balcao.sessao WHERE token_hash = $1`, [s]))[0]?.u as Date).getTime();
    const u0 = await uso();
    await rpc(c0(), api('resolver_sessao'), s, {});
    expect(await uso()).toBe(u0);                                   // dentro de 10 min: não grava
    await adm.query(`UPDATE balcao.sessao SET usada_em = usada_em - interval '9 minutes 30 seconds' WHERE token_hash = $1`, [s]);
    const u1 = await uso();
    await rpc(c0(), api('resolver_sessao'), s, {});
    expect(await uso()).toBe(u1);                                   // 9,5 min: ainda não
    await adm.query(`UPDATE balcao.sessao SET usada_em = usada_em - interval '30 seconds' WHERE token_hash = $1`, [s]);
    const u2 = await uso();
    await rpc(c0(), api('resolver_sessao'), s, {});
    expect(await uso()).toBeGreaterThan(u2);                        // passou de 10 min: grava
    // 7 dias sem uso
    await adm.query(`UPDATE balcao.sessao SET usada_em = clock_timestamp() - interval '6 days 23 hours' WHERE token_hash = $1`, [s]);
    expect((await rpc(c0(), api('resolver_sessao'), s, {})).status).toBe(200);
    await adm.query(`UPDATE balcao.sessao SET usada_em = clock_timestamp() - interval '7 days 1 minute' WHERE token_hash = $1`, [s]);
    expect((await rpc(c0(), api('resolver_sessao'), s, {})).status).toBe(401);
    // 30 dias no total, mesmo com uso recente
    const t = await sessaoDe(id);
    await adm.query(`UPDATE balcao.sessao SET criada_em = clock_timestamp() - interval '29 days 23 hours', expira_em = clock_timestamp() + interval '1 hour' WHERE token_hash = $1`, [t]);
    expect((await rpc(c0(), api('resolver_sessao'), t, {})).status).toBe(200);
    await adm.query(`UPDATE balcao.sessao SET criada_em = clock_timestamp() - interval '30 days 1 minute', expira_em = clock_timestamp() + interval '1 hour' WHERE token_hash = $1`, [t]);
    expect((await rpc(c0(), api('resolver_sessao'), t, {})).status).toBe(401);
    // vencimento gravado
    const v = await sessaoDe(id);
    await adm.query(`UPDATE balcao.sessao SET expira_em = clock_timestamp() - interval '1 second' WHERE token_hash = $1`, [v]);
    expect((await rpc(c0(), api('resolver_sessao'), v, {})).status).toBe(401);
  });

  it('troca de papel gera outro token (api.rotacionar_sessao); motivo e hash são validados', async () => {
    const id = await novaConta(); const s = await sessaoDe(id); const novo = sha(uniq());
    expect((await rpc(c0(), api('rotacionar_sessao'), s, { novo_hash: novo, motivo: 'qualquer' })).status).toBe(400);
    expect((await rpc(c0(), api('rotacionar_sessao'), s, { novo_hash: novo, motivo: 'papel' })).status).toBe(200);
    expect((await rpc(c0(), api('resolver_sessao'), s, {})).status).toBe(401);
    expect((await rpc(c0(), api('resolver_sessao'), novo, {})).status).toBe(200);
    expect((await rpc(c0(), api('rotacionar_sessao'), s, { novo_hash: sha(uniq()), motivo: 'papel' })).status).toBe(401); // a antiga não rotaciona de novo
  });

  it('revogar_sessoes_da_conta: a própria conta revoga as suas; conta alheia só com admin; poupar_atual', async () => {
    const id = await novaConta(); const alvo = await novaConta(); const admin = await novaConta();
    const a1 = await sessaoDe(id); const a2 = await sessaoDe(id); const t1 = await sessaoDe(alvo);
    expect((await rpc(c0(), api('revogar_sessoes_da_conta'), a1, { conta_id: alvo })).status).toBe(403);
    expect((await rpc(c0(), api('resolver_sessao'), t1, {})).status).toBe(200);
    expect((await rpc(c0(), api('revogar_sessoes_da_conta'), a1, { poupar_atual: true })).corpo.revogadas).toBe(1);
    expect((await rpc(c0(), api('resolver_sessao'), a1, {})).status).toBe(200);
    expect((await rpc(c0(), api('resolver_sessao'), a2, {})).status).toBe(401);
    await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [admin]);
    const sa = await sessaoDe(admin);
    expect((await rpc(c0(), api('revogar_sessoes_da_conta'), sa, { conta_id: alvo })).status).toBe(200);
    expect((await rpc(c0(), api('resolver_sessao'), t1, {})).status).toBe(401);
    expect((await rpc(c0(), api('revogar_sessoes_da_conta'), sha('nada'), {})).status).toBe(401);
  });

  it('A28: suspensa entra com acesso limitado; banida só contesta, exporta e exclui; em exclusão não entra', async () => {
    const sus = await novaConta('suspensa'); const ban = await novaConta('banida'); const exc = await novaConta('excluindo');
    const ss = await sessaoDe(sus); const sb = await sessaoDe(ban);
    expect((await rpc(c0(), api('abrir_sessao'), null, { token_hash: sha(uniq()), auth_user_id: exc })).corpo.codigo).toBe('CREDENCIAL_INVALIDA');
    expect((await rpc(c0(), api('resolver_sessao'), ss, {})).corpo).toMatchObject({ estado: 'suspensa', acesso: 'limitado' });
    expect((await rpc(c0(), api('resolver_sessao'), sb, {})).corpo).toMatchObject({ estado: 'banida', acesso: 'restrito' });
    const v = (s: string, acao: string): Promise<Resp> => rpc(c0(), api('verificar_acao'), s, { acao });
    for (const acao of ['ler', 'contestar', 'exportar', 'excluir']) {
      expect((await v(ss, acao)).status, `suspensa ${acao}`).toBe(200);
      expect((await v(sb, acao)).status, `banida ${acao}`).toBe(200);
    }
    for (const acao of ['publicar', 'revelar_contato']) {
      expect((await v(ss, acao)).corpo.codigo).toBe('CONTA_SUSPENSA');
      expect((await v(sb, acao)).corpo.codigo).toBe('CONTA_BANIDA');
    }
    const ok = await sessaoDe(await novaConta());
    for (const acao of ['publicar', 'revelar_contato', 'contestar', 'exportar', 'excluir', 'ler']) expect((await v(ok, acao)).status, acao).toBe(200);
    expect((await v(ok, 'inventada')).status).toBe(400);
    // suspender depois de logada vale na hora (a sessão é resolvida a cada chamada)
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = (SELECT conta_id FROM balcao.sessao WHERE token_hash = $1)`, [ok]);
    expect((await v(ok, 'publicar')).corpo.codigo).toBe('CONTA_SUSPENSA');
  });

  it('A22: papel forjado em corpo, contexto ou "token" não dá acesso; só a tabela papel vale; ninguém grava papel pela API', async () => {
    const id = await novaConta(); const s = await sessaoDe(id);
    const nPapeis = (): Promise<unknown[]> => q('SELECT * FROM balcao.papel');
    const antes = (await nPapeis()).length;
    const forjado = { acao: 'moderar', papel: 'admin', papeis: ['admin'], role: 'admin', app_metadata: { role: 'admin' }, jwt: { role: 'service_role' } };
    for (const acao of ['moderar', 'administrar']) {
      const r = await rpc(c0(), api('verificar_acao'), s, { ...forjado, acao }, { ...ctxDe(ipK()), papeis: ['admin'], role: 'admin', conta_id: id });
      expect([r.status, r.corpo.codigo]).toEqual([403, 'PAPEL_NAO_PERMITIDO']);
    }
    expect((await rpc(c0(), api('resolver_sessao'), s, { papeis: ['admin'] })).corpo.papeis).toEqual([]);
    expect(await nPapeis()).toHaveLength(antes);
    // papel só pela tabela
    await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [id]);
    expect((await rpc(c0(), api('verificar_acao'), s, { acao: 'moderar' })).status).toBe(200);
    expect((await rpc(c0(), api('verificar_acao'), s, { acao: 'administrar' })).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await rpc(c0(), api('resolver_sessao'), s, {})).corpo.papeis).toEqual(['moderador']);
    // retirado na tabela, perde na hora
    await adm.query(`DELETE FROM balcao.papel WHERE conta_id = $1`, [id]);
    expect((await rpc(c0(), api('verificar_acao'), s, { acao: 'moderar' })).corpo.codigo).toBe('PAPEL_NAO_PERMITIDO');
    // suspensa perde o papel
    await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [id]);
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [id]);
    expect((await rpc(c0(), api('verificar_acao'), s, { acao: 'administrar' })).corpo.codigo).toBe('CONTA_SUSPENSA');
    expect((await rpc(c0(), api('resolver_sessao'), s, {})).corpo.papeis).toEqual([]);
    // nenhuma RPC escreve em papel
    const fontes = await q<{ src: string }>(`SELECT p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('api','interno') AND p.proname NOT IN ('papel_conceder', 'papel_retirar', 'admin_inicial', 'exclusao_fase1')`);   // 0150: a exclusão da conta apaga os papéis da conta excluída (privacidade.test.ts). 0130: só admin concede/retira e o script cria o 1º admin (moderacao.test.ts)
    expect(fontes.some((f) => /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+balcao\.papel/i.test(f.src))).toBe(false);
  });

  it('sessão restrita: o banco escolhe o escopo; vale 15 min; não serve para ações normais', async () => {
    const id = await novaConta();
    const rec = await rpc(c0(), api('abrir_sessao_restrita'), null, { token_hash: sha(uniq()), auth_user_id: id, tipo: 'convite', escopo: 'cadastro' });
    expect(rec.corpo.escopo).toBe('recuperacao'); // o tipo do link não decide
    const k = await cadastroNovo();
    expect((await rpc(c0(), api('verificar_acao'), k.hash, { acao: 'ler' })).status).toBe(401);
    expect((await rpc(c0(), api('resolver_sessao'), k.hash, {})).corpo.escopo).toBe('cadastro');
    expect((await rpc(c0(), api('abrir_sessao_restrita'), null, { token_hash: sha(uniq()), auth_user_id: crypto.randomUUID() })).corpo.codigo).toBe('LINK_INVALIDO');
    await adm.query(`UPDATE balcao.sessao SET expira_em = clock_timestamp() - interval '1 second' WHERE token_hash = $1`, [k.hash]);
    expect((await rpc(c0(), api('resolver_sessao'), k.hash, {})).status).toBe(401);
    const janela = (await q<{ m: number }>(`SELECT extract(epoch FROM expira_em - criada_em)::int AS m FROM balcao.sessao WHERE escopo = 'recuperacao' ORDER BY id DESC LIMIT 1`))[0]?.m;
    expect(janela).toBe(15 * 60);
  });
});

describe('cadastro pendente: limites, idempotência, expiração e corridas', () => {
  const base = (): Record<string, unknown> => ({ email_hmac: sha(`email-${uniq()}`), nome: 'Pessoa Ficticia', uf: 'SP', versao_termos: '1', versao_privacidade: '1', aceite: true, maioridade: true });
  const ini = (d: Record<string, unknown>, ip = ipK()): Promise<Resp> => rpc(c0(), api('iniciar_cadastro'), null, d, ctxDe(ip));

  it('validação: sem aceite ou maioridade, UF ou nome inválidos, campos ausentes e entrada que não é objeto são recusados (400)', async () => {
    for (const ruim of [{ aceite: false }, { maioridade: false }, { aceite: 'true' }, { uf: 'XX' }, { nome: 'A' }, { nome: 'x'.repeat(61) }, { email_hmac: 'curto' }, { versao_termos: '' }]) {
      expect((await ini({ ...base(), ...ruim })).status, JSON.stringify(ruim)).toBe(400);
    }
    const sem = base(); delete sem.aceite;
    expect((await ini(sem)).status).toBe(400);
    expect((await rpc(c0(), api('iniciar_cadastro'), null, [1, 2], ctxDe(ipK()))).status).toBe(400);
    expect((await rpc(c0(), api('iniciar_cadastro'), null, null, ctxDe(ipK()))).status).toBe(400);
    expect((await rpc(c0(), api('iniciar_cadastro'), null, base(), { req_id: 'curto', ip_hmac: ipK() })).status).toBe(400);
    expect((await rpc(c0(), api('iniciar_cadastro'), null, base(), { req_id: 'req-12345678' })).status).toBe(400);
    expect((await rpc(c0(), api('iniciar_cadastro'), null, base(), 'texto')).status).toBe(400);
    expect((await rpc(c0(), api('reservar_tentativa'), null, { tipo: 'login' }, ctxDe(ipK()))).status).toBe(400);
    expect((await rpc(c0(), api('reservar_tentativa'), null, { tipo: "login'; DROP TABLE balcao.conta;--", conta_chave: contaK() }, ctxDe(ipK()))).status).toBe(400);
    expect(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM pg_tables WHERE tablename = 'conta' AND schemaname = 'balcao'`))[0]?.n)).toBe(1);
  });

  it('caso novo cria "convidando"; repetir é idempotente (mesma linha); conta existente não cria linha; só o servidor vê o caso', async () => {
    const d = base();
    const a = await ini(d);
    expect(a.corpo).toMatchObject({ caso: 'novo', auth_user_id: null });
    const b = await ini(d);
    expect(b.corpo).toMatchObject({ caso: 'pendente', cadastro_id: a.corpo.cadastro_id });
    expect(await q(`SELECT 1 FROM balcao.cadastro_pendente WHERE email_hmac = $1`, [d.email_hmac])).toHaveLength(1);
    const id = await novaConta();
    const c = await ini({ ...base(), email_hmac: sha(`mail-${id}`) });
    expect(c.corpo).toEqual({ caso: 'concluida' });
    expect(await q(`SELECT 1 FROM balcao.cadastro_pendente WHERE email_hmac = $1`, [sha(`mail-${id}`)])).toHaveLength(0);
  });

  it('A03: 5 cadastros por hora por IP; o 6º recebe 429 com Retry-After; passada a hora, volta', async () => {
    const ip = ipK();
    for (let i = 0; i < 5; i++) expect((await ini(base(), ip)).status).toBe(200);
    const r = await ini(base(), ip);
    expect([r.status, r.corpo.codigo]).toEqual([429, 'LIMITE_ATINGIDO']);
    expect(r.corpo.retry_after).toBeGreaterThan(3500);
    expect((await ini(base(), ipK())).status).toBe(200);
    await envelhecer('3601 seconds');
    expect((await ini(base(), ip)).status).toBe(200);
  });

  it('fluxo completo: vincular, iniciar_conclusao, concluir_cadastro cria a conta e apaga os dados pessoais; repetir não duplica', async () => {
    const k = await cadastroNovo();
    const i1 = await rpc(c0(), api('iniciar_conclusao'), k.hash, dadosConclusao);
    expect(i1.status).toBe(200);
    const op = i1.corpo.operacao_id as string;
    expect((await rpc(c0(), api('iniciar_conclusao'), k.hash, dadosConclusao)).corpo.operacao_id).toBe(op); // idempotente com a trava viva
    expect((await rpc(c0(), api('iniciar_conclusao'), k.hash, { ...dadosConclusao, aceite: false })).status).toBe(400);
    expect((await rpc(c0(), api('concluir_cadastro'), k.hash, { operacao_id: crypto.randomUUID() })).status).toBe(409);
    expect((await rpc(c0(), api('concluir_cadastro'), sha('sem-sessao'), { operacao_id: op })).status).toBe(401);
    const c1 = await rpc(c0(), api('concluir_cadastro'), k.hash, { operacao_id: op });
    expect(c1.status).toBe(201);
    expect(c1.corpo.conta).toMatchObject({ id: k.authId, nome: 'Pessoa Ficticia', uf: 'SP', estado: 'ativa' });
    const c2 = await rpc(c0(), api('concluir_cadastro'), k.hash, { operacao_id: op });
    expect([c2.status, c2.corpo.ja_concluido]).toEqual([200, true]);
    expect(await q(`SELECT 1 FROM balcao.conta WHERE id = $1`, [k.authId])).toHaveLength(1);
    expect((await rpc(c0(), api('iniciar_conclusao'), k.hash, dadosConclusao)).corpo.ja_concluido).toBe(true);
    const linha = (await q<Record<string, unknown>>(`SELECT * FROM balcao.cadastro_pendente WHERE id = $1`, [k.id]))[0];
    expect(linha).toMatchObject({ estado: 'concluido', email_hmac: null, nome: null, uf: null, versao_termos: null, operacao_id: null, trava_ate: null });
    const conta = (await q<{ email_hmac: string; email_confirmado_em: Date | null }>(`SELECT email_hmac, email_confirmado_em FROM balcao.conta WHERE id = $1`, [k.authId]))[0];
    expect(conta?.email_hmac).toBe(k.email);
    expect(conta?.email_confirmado_em).toBeInstanceOf(Date);
    // a pessoa já pode entrar (token novo); e o mesmo e-mail agora é "concluída"
    expect((await rpc(c0(), api('abrir_sessao'), null, { token_hash: sha(uniq()), auth_user_id: k.authId })).status).toBe(201);
    expect((await ini({ ...base(), email_hmac: k.email })).corpo.caso).toBe('concluida');
  });

  it('vincular_auth_cadastro: repetir o mesmo id é seguro; outro id e id de conta existente são recusados', async () => {
    const d = base(); const a = await ini(d); const id = a.corpo.cadastro_id as string; const auth = crypto.randomUUID();
    expect((await rpc(c0(), api('vincular_auth_cadastro'), null, { cadastro_id: id, auth_user_id: auth })).status).toBe(200);
    expect((await rpc(c0(), api('vincular_auth_cadastro'), null, { cadastro_id: id, auth_user_id: auth })).status).toBe(200);
    expect((await rpc(c0(), api('vincular_auth_cadastro'), null, { cadastro_id: id, auth_user_id: crypto.randomUUID() })).status).toBe(409);
    const b = await ini(base());
    expect((await rpc(c0(), api('vincular_auth_cadastro'), null, { cadastro_id: b.corpo.cadastro_id, auth_user_id: auth })).status).toBe(409);
    expect((await rpc(c0(), api('vincular_auth_cadastro'), null, { cadastro_id: b.corpo.cadastro_id, auth_user_id: await novaConta() })).status).toBe(409);
    expect((await rpc(c0(), api('vincular_auth_cadastro'), null, { cadastro_id: crypto.randomUUID(), auth_user_id: crypto.randomUUID() })).status).toBe(404);
  });

  it('prazo da conclusão: com a trava vencida é preciso iniciar de novo (operação nova); a antiga é recusada', async () => {
    const k = await cadastroNovo();
    const op1 = (await rpc(c0(), api('iniciar_conclusao'), k.hash, dadosConclusao)).corpo.operacao_id as string;
    await envelhecer('301 seconds');
    await adm.query(`UPDATE balcao.sessao SET expira_em = clock_timestamp() + interval '10 minutes' WHERE token_hash = $1`, [k.hash]);
    expect((await rpc(c0(), api('concluir_cadastro'), k.hash, { operacao_id: op1 })).corpo.codigo).toBe('CONFLITO');
    const op2 = (await rpc(c0(), api('iniciar_conclusao'), k.hash, dadosConclusao)).corpo.operacao_id as string;
    expect(op2).not.toBe(op1);
    expect((await rpc(c0(), api('concluir_cadastro'), k.hash, { operacao_id: op1 })).status).toBe(409);
    expect((await rpc(c0(), api('concluir_cadastro'), k.hash, { operacao_id: op2 })).status).toBe(201);
  });

  it('expiração de 7 dias: depois do prazo não conclui; o job marca "expirando" só sem conta e sem trava viva; novo pedido recebe 503', async () => {
    const k = await cadastroNovo();
    await adm.query(`UPDATE balcao.cadastro_pendente SET expira_em = clock_timestamp() - interval '1 second' WHERE id = $1`, [k.id]);
    expect((await rpc(c0(), api('iniciar_conclusao'), k.hash, dadosConclusao)).corpo.codigo).toBe('CADASTRO_EXPIRADO');
    // conclusão em andamento com trava viva não é expirada pelo job
    const v = await cadastroNovo();
    await rpc(c0(), api('iniciar_conclusao'), v.hash, dadosConclusao);
    await adm.query(`UPDATE balcao.cadastro_pendente SET expira_em = clock_timestamp() - interval '1 second' WHERE id = $1`, [v.id]);
    // conta existente (id igual) bloqueia a expiração
    const w = await cadastroNovo();
    await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf) VALUES ($1, $2, 'Pessoa Ficticia', 'SP')`, [w.authId, sha(uniq())]);
    await adm.query(`UPDATE balcao.cadastro_pendente SET expira_em = clock_timestamp() - interval '1 second' WHERE id = $1`, [w.id]);
    const job = await rpc(c0(), api('marcar_cadastro_expirando'), null, { limite: 500 }, ctxDe(ipK()));
    expect(job.status).toBe(200);
    const est = async (id: string): Promise<string> => (await q<{ estado: string }>(`SELECT estado FROM balcao.cadastro_pendente WHERE id = $1`, [id]))[0]?.estado ?? '';
    expect([await est(k.id), await est(v.id), await est(w.id)]).toEqual(['expirando', 'concluindo', 'pendente']);
    expect((await rpc(c0(), api('marcar_cadastro_expirando'), null, { limite: 0 })).status).toBe(400);
    expect((await rpc(c0(), api('marcar_cadastro_expirando'), null, { limite: 'x' })).status).toBe(400);
    // depois de expirando: tudo recusa
    expect((await rpc(c0(), api('concluir_cadastro'), k.hash, { operacao_id: crypto.randomUUID() })).corpo.codigo).toBe('CADASTRO_EXPIRADO');
    expect((await rpc(c0(), api('iniciar_conclusao'), k.hash, dadosConclusao)).corpo.codigo).toBe('CADASTRO_EXPIRADO');
    expect((await rpc(c0(), api('abrir_sessao_restrita'), null, { token_hash: sha(uniq()), auth_user_id: k.authId })).corpo.codigo).toBe('CADASTRO_EXPIRADO');
    const novo = await rpc(c0(), api('iniciar_cadastro'), null, { ...base(), email_hmac: k.email }, ctxDe(ipK()));
    expect([novo.status, novo.corpo.codigo]).toEqual([503, 'INDISPONIVEL']);
    // trava vencida e prazo vencido: o job expira
    await adm.query(`UPDATE balcao.cadastro_pendente SET trava_ate = clock_timestamp() - interval '1 second' WHERE id = $1`, [v.id]);
    await rpc(c0(), api('marcar_cadastro_expirando'), null, { limite: 500 });
    expect(await est(v.id)).toBe('expirando');
    expect(await invarianteCadastro()).toEqual([]);
  });

  /** Duas conexões reais; `abrir` é a transação que fica aberta segurando a linha. */
  async function prepararRace(): Promise<{ k: Awaited<ReturnType<typeof cadastroNovo>>; op: string }> {
    const k = await cadastroNovo();
    const op = (await rpc(c0(), api('iniciar_conclusao'), k.hash, dadosConclusao)).corpo.operacao_id as string;
    return { k, op };
  }
  async function esperarBloqueio(padrao: string): Promise<void> {
    for (let i = 0; i < 400; i++) {
      const n = Number((await q<{ n: string }>(
        `SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND wait_event IN ('transactionid','tuple') AND query ILIKE $1`, [`%${padrao}%`]))[0]?.n);
      if (n >= 1) return;
      await esperar(25);
    }
    throw new Error('a segunda conexão não bloqueou na linha');
  }

  it('corrida (forçada): a conclusão ganha, a expiração chega depois, espera a linha e não expira nem desfaz a conta', async () => {
    const { k, op } = await prepararRace();
    // trava viva por 4 s e prazo do cadastro já vencido: a conclusão ainda é válida; o job só age quando a trava vencer
    await adm.query(`UPDATE balcao.cadastro_pendente SET expira_em = clock_timestamp() - interval '1 minute', trava_ate = clock_timestamp() + interval '4 seconds' WHERE id = $1`, [k.id]);
    const [a, b] = [bff[1] as pg.Client, bff[2] as pg.Client];
    await a.query('BEGIN');
    const conclusao = await rpc(a, api('concluir_cadastro'), k.hash, { operacao_id: op });   // linha travada, ainda sem COMMIT
    expect(conclusao.status).toBe(201);
    await esperar(4300);                                                                      // a trava (gravada) já venceu para quem olhar de fora
    const job = rpc(b, api('marcar_cadastro_expirando'), null, { limite: 500 });
    await esperarBloqueio('marcar_cadastro_expirando');
    await a.query('COMMIT');
    expect((await job).status).toBe(200);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.cadastro_pendente WHERE id = $1`, [k.id]))[0]?.estado).toBe('concluido');
    expect(await q(`SELECT 1 FROM balcao.conta WHERE id = $1`, [k.authId])).toHaveLength(1);
    expect(await invarianteCadastro()).toEqual([]);
  });

  it('corrida (forçada): a expiração ganha; a conclusão que esperava a linha recebe CADASTRO_EXPIRADO e nenhuma conta nasce', async () => {
    const { k, op } = await prepararRace();
    await adm.query(`UPDATE balcao.cadastro_pendente SET expira_em = clock_timestamp() - interval '1 minute', trava_ate = clock_timestamp() - interval '1 second' WHERE id = $1`, [k.id]);
    const [a, b] = [bff[1] as pg.Client, bff[2] as pg.Client];
    await a.query('BEGIN');
    const job = await rpc(a, api('marcar_cadastro_expirando'), null, { limite: 500 });      // marca e segura a linha
    expect(job.status).toBe(200);
    const conclusao = rpc(b, api('concluir_cadastro'), k.hash, { operacao_id: op });
    await esperarBloqueio('concluir_cadastro');
    await a.query('COMMIT');
    const r = await conclusao;
    expect([r.status, r.corpo.codigo]).toEqual([409, 'CADASTRO_EXPIRADO']);
    expect(await q(`SELECT 1 FROM balcao.conta WHERE id = $1`, [k.authId])).toHaveLength(0);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.cadastro_pendente WHERE id = $1`, [k.id]))[0]?.estado).toBe('expirando');
    expect(await invarianteCadastro()).toEqual([]);
  });

  it('negativo: um job de expiração SEM a conferência da trava e do estado quebra a invariante, e o teste a detecta', async () => {
    const { k, op } = await prepararRace();
    await adm.query(`UPDATE balcao.cadastro_pendente SET expira_em = clock_timestamp() - interval '1 minute', trava_ate = clock_timestamp() + interval '2 seconds' WHERE id = $1`, [k.id]);
    const a = bff[1] as pg.Client;
    await a.query('BEGIN');
    expect((await rpc(a, api('concluir_cadastro'), k.hash, { operacao_id: op })).status).toBe(201);
    await esperar(2300);
    // variante errada: só olha o prazo do cadastro
    const ruim = trava.query(`UPDATE balcao.cadastro_pendente SET estado = 'expirando' WHERE id = $1 AND expira_em <= clock_timestamp()`, [k.id]);
    await esperarBloqueio('UPDATE balcao.cadastro_pendente');
    await a.query('COMMIT');
    // o próprio banco recusa (CHECK cadastro_email): defesa em profundidade, além da conferência do job
    const erro = await ruim.then(() => null, (e: { code?: string; constraint?: string }) => e);
    expect(erro).toMatchObject({ code: '23514', constraint: 'cadastro_email' });
    expect(await invarianteCadastro()).toEqual([]);
    // variante errada que o CHECK não pega ("limpo" com conta existente): a invariante do teste a detecta
    await adm.query(`UPDATE balcao.cadastro_pendente SET estado = 'limpo' WHERE id = $1 AND expira_em <= clock_timestamp()`, [k.id]);
    expect((await invarianteCadastro()).length).toBeGreaterThan(0);
    await adm.query(`UPDATE balcao.cadastro_pendente SET estado = 'concluido' WHERE id = $1`, [k.id]);
    expect(await invarianteCadastro()).toEqual([]);
  });
});

describe('migração: reaplicar não muda nada', () => {
  it('a 0110 repetida (SQL de novo) e o executor de novo não alteram catálogo nem valores de config', async () => {
    await config('login_limite_par', 12);
    const antes = await instantaneo(adm);
    const valores = await q(`SELECT chave, valor, versao FROM balcao.config ORDER BY 1`);
    const sqls = ['0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510'].map((n) => fs.readFileSync(path.join(DIR_MIGRACOES, lerMigracoes().find((a) => a.nome.startsWith(n))?.nome ?? ''), 'utf8'));
    for (let i = 0; i < 2; i++) {
      await m.query('BEGIN');
      for (const sql of sqls) await m.query(sql);
      await m.query('COMMIT');
      expect(await instantaneo(adm)).toEqual(antes);
      expect(await violacoes(adm)).toEqual([]);
    }
    expect(await q(`SELECT chave, valor, versao FROM balcao.config ORDER BY 1`)).toEqual(valores); // ON CONFLICT DO NOTHING
    expect((await executar(m)).aplicadas).toEqual([]);
    await config('login_limite_par', 10);
  });
});
