/**
 * Prova R2, parte 2 (A39 remoto): chamadas REAIS à API do Supabase (PostgREST) no projeto descartável, com
 * chave pública (publishable e anon legada), JWT de um usuário fictício e chave secreta (secret e service_role legada).
 * Os schemas api, balcao e interno ficam EXPOSTOS de propósito no projeto de prova: quem barra é a permissão do banco.
 *
 *   node infra/provas/r2-api.ts <ref-do-projeto-de-prova>
 *
 * Chaves e senha vêm de D:\Temp\balcao-provas\r2 (fora do Git) e nunca são impressas. O usuário fictício é apagado no fim.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const DIR = 'D:\\Temp\\balcao-provas\\r2';
const HOST = 'aws-0-sa-east-1.pooler.supabase.com';
const ref = process.argv[2] ?? '';
const ligado = JSON.parse(fs.readFileSync(path.join(DIR, 'supabase', '.temp', 'linked-project.json'), 'utf8')) as { ref?: string; name?: string };
if (!/^[a-z0-9]{20}$/.test(ref) || ligado.ref !== ref || ligado.name !== 'balcao-provas') throw new Error('recusado: só o projeto de prova "balcao-provas".');
const URL_BASE = `https://${ref}.supabase.co`;
const brutas = JSON.parse(fs.readFileSync(path.join(DIR, 'chaves.json'), 'utf8')) as { name: string; type: string; api_key: string }[];
const chave = (tipo: string, nome?: string) => {
  const k = brutas.find((x) => x.type === tipo && (nome === undefined || x.name === nome))?.api_key;
  if (!k) throw new Error(`chave ${tipo} ausente`);
  return k;
};
const PUB = chave('publishable');
const SEC = chave('secret');
const ANON = chave('legacy', 'anon');
const SRV = chave('legacy', 'service_role');

// Exposição atual da Data API: se `balcao` não estiver exposto (formato de produção), só registra a evidência e sai.
const sonda = await fetch(`${URL_BASE}/rest/v1/`, { headers: { apikey: SEC, 'Accept-Profile': 'balcao' } });
const sondaCodigo = String(((await sonda.json().catch(() => ({}))) as { code?: unknown }).code ?? '');
if (sondaCodigo === 'PGRST106') {
  const ev = { data: new Date().toISOString(), pedidoABalcaoComSecreta: { http: sonda.status, codigo: sondaCodigo } };
  fs.writeFileSync(path.join(DIR, 'r2-api-fechado.json'), JSON.stringify(ev, null, 2));
  console.log(`balcao não exposto: HTTP ${sonda.status} ${sondaCodigo} (gravado em r2-api-fechado.json)`);
  process.exit(0);
}

// Funções de exemplo (nomes e argumentos lidos do catálogo; os valores são nulos ou vazios)
const ca = fs.readFileSync(path.join(DIR, 'supabase-ca.crt'), 'utf8');
const db = new pg.Client({ host: HOST, port: 5432, database: 'postgres', user: `postgres.${ref}`, password: fs.readFileSync(path.join(DIR, 'senha-descartavel.txt'), 'utf8').trim(),
  ssl: { ca, rejectUnauthorized: true, servername: HOST } });
db.on('error', () => {});
await db.connect();
const amostra = async (esq: string, sec: boolean) => (await db.query<{ f: string; args: string[] | null }>(
  `SELECT p.proname AS f, p.proargnames AS args FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = $1 AND p.prosecdef = $2 AND p.prokind = 'f' AND p.proargnames IS NOT NULL AND p.pronargs > 0
      AND NOT EXISTS (SELECT 1 FROM unnest(p.proargmodes) m WHERE m <> 'i') ORDER BY p.proname LIMIT 1`, [esq, sec])).rows[0];
const internoSec = await amostra('interno', true);
const internoNormal = await amostra('interno', false);
const corpoNulo = (args: string[] | null | undefined) => Object.fromEntries((args ?? []).map((a) => [a, null]));

// Usuário fictício (Auth admin com a chave secreta) e o JWT dele
const email = `r2-${crypto.randomBytes(4).toString('hex')}@example.com`;
const senhaUsuario = crypto.randomBytes(18).toString('base64url');
const criar = await fetch(`${URL_BASE}/auth/v1/admin/users`, {
  method: 'POST', headers: { apikey: SEC, Authorization: `Bearer ${SEC}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password: senhaUsuario, email_confirm: true }),
});
const usuario = (await criar.json()) as { id?: string };
const tok = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
  method: 'POST', headers: { apikey: PUB, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: senhaUsuario }),
}).catch(() => null);
const jwt = ((await tok?.json().catch(() => ({}))) as { access_token?: string } | undefined)?.access_token;
if (!usuario.id || !jwt) {
  // Falhou antes do try principal: apaga aqui o que tiver sido criado
  if (usuario.id) await fetch(`${URL_BASE}/auth/v1/admin/users/${usuario.id}`, { method: 'DELETE', headers: { apikey: SEC, Authorization: `Bearer ${SEC}` } }).catch(() => {});
  await db.end();
  throw new Error(`usuário fictício não criado ou sem token (${criar.status}/${tok?.status ?? 'rede'}); o que foi criado foi apagado`);
}

const apagarUsuario = async () => {
  const del = await fetch(`${URL_BASE}/auth/v1/admin/users/${String(usuario.id)}`, { method: 'DELETE', headers: { apikey: SEC, Authorization: `Bearer ${SEC}` } });
  const restou = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM auth.users')).rows[0]?.n;
  return del.ok && restou === 0;
};
let usuarioFicticioApagado = false;
try {
const credenciais: Record<string, Record<string, string>> = {
  publishable: { apikey: PUB },
  anon_legada: { apikey: ANON, Authorization: `Bearer ${ANON}` },
  jwt_usuario: { apikey: PUB, Authorization: `Bearer ${jwt}` },
  secret: { apikey: SEC },
  service_role_legada: { apikey: SRV, Authorization: `Bearer ${SRV}` },
};
const SECRETAS = new Set(['secret', 'service_role_legada']);

interface Caso { nome: string; metodo: string; caminho: string; perfil: string; corpo?: unknown; esperaOkSecreta: boolean }
const casos: Caso[] = [];
for (const t of ['balcao.conta', 'balcao.conta_email', 'balcao.contato', 'balcao.auditoria', 'balcao.anuncio', 'balcao.config', 'interno.historico_migracao']) {
  const [esq, tab] = t.split('.') as [string, string];
  casos.push({ nome: `ler ${t}`, metodo: 'GET', caminho: `/rest/v1/${tab}?select=*&limit=1`, perfil: esq, esperaOkSecreta: false });
}
casos.push({ nome: 'inserir balcao.auditoria', metodo: 'POST', caminho: '/rest/v1/auditoria', perfil: 'balcao', corpo: { ator_tipo: 'script', acao: 'prova.r_dois', alvo_tipo: 'prova' }, esperaOkSecreta: false });
casos.push({ nome: 'apagar balcao.auditoria', metodo: 'DELETE', caminho: '/rest/v1/auditoria?acao=eq.prova', perfil: 'balcao', esperaOkSecreta: false });
casos.push({ nome: 'alterar balcao.conta', metodo: 'PATCH', caminho: '/rest/v1/conta?id=eq.00000000-0000-0000-0000-000000000000', perfil: 'balcao', corpo: { nome: 'x' }, esperaOkSecreta: false });
casos.push({ nome: 'RPC api.anuncios_publicos', metodo: 'POST', caminho: '/rest/v1/rpc/anuncios_publicos', perfil: 'api', corpo: { p_sessao_hash: null, p_ctx: {}, p_dados: {} }, esperaOkSecreta: true });
if (internoSec) casos.push({ nome: `RPC interno.${internoSec.f} (security definer)`, metodo: 'POST', caminho: `/rest/v1/rpc/${internoSec.f}`, perfil: 'interno', corpo: corpoNulo(internoSec.args), esperaOkSecreta: false });
if (internoNormal) casos.push({ nome: `RPC interno.${internoNormal.f}`, metodo: 'POST', caminho: `/rest/v1/rpc/${internoNormal.f}`, perfil: 'interno', corpo: corpoNulo(internoNormal.args), esperaOkSecreta: false });
casos.push({ nome: 'listar tabelas pelo OpenAPI de balcao', metodo: 'GET', caminho: '/rest/v1/', perfil: 'balcao', esperaOkSecreta: false });
casos.push({ nome: 'GraphQL: tipos de balcao visíveis', metodo: 'POST', caminho: '/graphql/v1', perfil: '', corpo: { query: '{ __schema { queryType { fields { name } } } }' }, esperaOkSecreta: false });

const linhas: Record<string, unknown>[] = [];
const falhas: string[] = [];
for (const c of casos) {
  for (const [quem, h] of Object.entries(credenciais)) {
    const headers: Record<string, string> = { ...h, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
    if (c.perfil) headers[c.metodo === 'GET' ? 'Accept-Profile' : 'Content-Profile'] = c.perfil;
    const r = await fetch(`${URL_BASE}${c.caminho}`, { method: c.metodo, headers, body: c.corpo === undefined ? undefined : JSON.stringify(c.corpo) });
    const texto = await r.text();
    let codigo = '';
    try { codigo = String((JSON.parse(texto) as { code?: unknown }).code ?? ''); } catch { /* corpo não JSON */ }
    let ok = r.ok;
    let detalhe = '';
    if (c.caminho === '/rest/v1/') {
      // OpenAPI: falha se listar QUALQUER tabela ou função do schema
      const paths = ok ? Object.keys((JSON.parse(texto) as { paths?: Record<string, unknown> }).paths ?? {}).filter((p) => p !== '/') : [];
      detalhe = `${paths.length} caminhos`;
      ok = paths.length > 0;
    } else if (c.caminho === '/graphql/v1') {
      const g = (() => { try { return JSON.parse(texto) as { data?: { __schema?: { queryType?: { fields?: { name: string }[] } | null } }; errors?: { message?: string }[] }; } catch { return {}; } })();
      if (!g.data?.__schema) {
        // Sem esquema na resposta (erro ou GraphQL desligado): não prova nada sobre visibilidade
        detalhe = `INCONCLUSIVO: ${(g.errors ?? []).map((e) => String(e.message ?? '')).join('; ').slice(0, 120) || 'sem data.__schema'}`;
        ok = false;
      } else {
        const campos = (g.data.__schema.queryType?.fields ?? []).map((f) => f.name);
        const nossos = campos.filter((n) => /conta|anuncio|auditoria|contato|historico/i.test(n));
        detalhe = `${campos.length} campos, ${nossos.length} do projeto${g.data.__schema.queryType ? '' : ' (queryType nulo)'}`;
        ok = nossos.length > 0;
      }
    }
    // OpenAPI: com a chave secreta o Supabase lista nomes de tabelas e colunas de QUALQUER schema exposto, sem dar acesso aos dados.
    // Não reprova a R2 (o acesso continua negado acima), mas exige expor só `api` na Data API (L9). Registrado como observação.
    const soMetadado = c.caminho === '/rest/v1/' && SECRETAS.has(quem);
    const esperado = soMetadado ? ok : SECRETAS.has(quem) && c.esperaOkSecreta;
    linhas.push({ caso: c.nome, quem, http: r.status, codigo, ok, detalhe });
    if (ok !== esperado) falhas.push(`${c.nome} com ${quem}: HTTP ${r.status} ${codigo} (esperado ${esperado ? 'permitido' : 'negado'})`);
  }
}

usuarioFicticioApagado = await apagarUsuario();
const res = { data: new Date().toISOString(), funcoesInternoTestadas: [internoSec?.f, internoNormal?.f], linhas, usuarioFicticioApagado, falhas };
fs.writeFileSync(path.join(DIR, 'r2-api-resultado.json'), JSON.stringify(res, null, 2));
const resumo = new Map<string, string[]>();
for (const l of linhas) resumo.set(String(l.caso), [...(resumo.get(String(l.caso)) ?? []), `${String(l.quem)}=${String(l.http)}${l.codigo ? `/${String(l.codigo)}` : ''}${l.detalhe ? ` (${String(l.detalhe)})` : ''}`]);
for (const [k, v] of resumo) console.log(`${k}: ${v.join(', ')}`);
console.log(`usuário fictício apagado: ${String(res.usuarioFicticioApagado)}`);
console.log(falhas.length ? `\nR2 parte 2: ${falhas.length} FALHA(S)\n${falhas.join('\n')}` : '\nR2 parte 2: sem falhas');
} finally {
  if (!usuarioFicticioApagado) usuarioFicticioApagado = await apagarUsuario().catch(() => false);
  if (!usuarioFicticioApagado) console.log('ATENÇÃO: usuário fictício NÃO foi apagado; apagar pelo painel do projeto de prova.');
  await db.end();
}
