/**
 * Prova R5, parte e-mail: SMTP do Gmail da conta dedicada (senha de app) ligado no Auth do projeto DESCARTÁVEL
 * `balcao-provas`, com envios reais pelo adaptador REAL (apps/bff/src/auth-supabase.ts) para 3 caixas de 3 provedores.
 *
 *   node infra/provas/r5-email.ts <ref>
 *
 * Precisa de SUPABASE_ACCESS_TOKEN no ambiente (token da CLI; só no processo) e, fora do Git, em D:\Temp\balcao-provas\r5:
 *   smtp.json           {"usuario": "<gmail dedicado>", "senhaApp": "<16 letras>"}
 *   destinatarios.json  ["<caixa no provedor 1>", "<caixa no provedor 2>", "<caixa no provedor 3>"]
 * Envia 5 mensagens: recuperação (caixa 1), troca de e-mail (caixa 2) e convite (caixas 1, 2 e 3). Endereços, senha e
 * links nunca são impressos. No fim apaga as contas criadas e desliga o SMTP do projeto de prova, mesmo se algo falhar.
 * A entrega (caixa de entrada x spam) é conferida pelo Rafael nas caixas e anotada no resultado.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { criarAuthSupabase } from '../../apps/bff/src/auth-supabase.ts';

const DIR_R2 = 'D:\\Temp\\balcao-provas\\r2';
const DIR = 'D:\\Temp\\balcao-provas\\r5';
const ref = process.argv[2] ?? '';
const ligado = JSON.parse(fs.readFileSync(path.join(DIR_R2, 'supabase', '.temp', 'linked-project.json'), 'utf8')) as { ref?: string; name?: string };
if (!/^[a-z0-9]{20}$/.test(ref) || ligado.ref !== ref || ligado.name !== 'balcao-provas') throw new Error('recusado: só o projeto de prova "balcao-provas".');
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN ?? '';
if (!TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN ausente');

const smtp = JSON.parse(fs.readFileSync(path.join(DIR, 'smtp.json'), 'utf8')) as { usuario?: string; senhaApp?: string };
const dest = JSON.parse(fs.readFileSync(path.join(DIR, 'destinatarios.json'), 'utf8')) as string[];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
if (!smtp.usuario || !EMAIL.test(smtp.usuario) || !/^[a-z]{16}$/.test((smtp.senhaApp ?? '').replace(/\s/g, ''))) throw new Error('smtp.json inválido (usuario + senhaApp de 16 letras)');
if (dest.length !== 3 || !dest.every((e) => EMAIL.test(e))) throw new Error('destinatarios.json precisa de 3 e-mails');
const dominios = new Set(dest.map((e) => e.split('@')[1]?.toLowerCase()));
if (dominios.size !== 3) throw new Error('as 3 caixas precisam ser de 3 provedores diferentes');
const provedor = (i: number) => `caixa ${i + 1} (${dest[i]?.split('@')[1]})`;

const chaves = JSON.parse(fs.readFileSync(path.join(DIR_R2, 'chaves.json'), 'utf8')) as { type: string; api_key: string }[];
const SEC = chaves.find((k) => k.type === 'secret')?.api_key ?? '';
const PUB = chaves.find((k) => k.type === 'publishable')?.api_key ?? '';
const URL_BASE = `https://${ref}.supabase.co`;
// Guarda o status e o código de erro da última chamada do adaptador (o adaptador só devolve sim/não).
let ultima = '';
const fetchRegistrado: typeof fetch = async (u, i) => {
  try {
    const r = await fetch(u, i);
    const t = await r.clone().text();
    const cod = /"(?:error_code|code|msg)":\s*"?([^",}]{1,80})/.exec(t)?.[1] ?? '';
    ultima = `http ${r.status}${cod ? ` ${cod}` : ''}`;
    return r;
  } catch (e) {
    ultima = `rede: ${(e as Error).name}`;
    throw e;
  }
};
const auth = criarAuthSupabase({ url: URL_BASE, chaveSecreta: SEC, timeoutMs: 30_000, fetch: fetchRegistrado });
const GER = `https://api.supabase.com/v1/projects/${ref}`;
const ger = async (metodo: string, caminho: string, corpo?: unknown) => {
  const r = await fetch(`${GER}${caminho}`, { method: metodo, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  return { http: r.status, corpo: (await r.json().catch(() => ({}))) as Record<string, unknown> };
};
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function aguardarAuth() {
  await espera(3000);
  for (let i = 0; i < 60; i++) {
    const r = await fetch(`${URL_BASE}/auth/v1/health`, { headers: { apikey: PUB } }).catch(() => null);
    if (r?.ok) return;
    await espera(2000);
  }
  throw new Error('Auth não voltou depois do ajuste');
}
const admin = async (metodo: string, caminho: string, corpo?: unknown) => {
  const r = await fetch(`${URL_BASE}/auth/v1${caminho}`, { method: metodo, headers: { apikey: SEC, authorization: `Bearer ${SEC}`, 'content-type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  const t = await r.text();
  return { http: r.status, j: (t ? JSON.parse(t) : {}) as Record<string, unknown> };
};

const rodada = crypto.randomBytes(4).toString('hex');
const res: Record<string, unknown> = { rodada, quando: new Date().toISOString(), provedores: [...dominios] };
let falhas = 0;
const conferir = (nome: string, ok: boolean, obs: unknown = '') => {
  res[nome] = { ok, obs };
  if (!ok) falhas++;
  console.log(`${ok ? 'OK  ' : 'FALHOU'} ${nome} ${typeof obs === 'string' ? obs : JSON.stringify(obs)}`);
};
const criados = new Set<string>();
const enviados: { n: number; tipo: string; caixa: string; hora: string }[] = [];
const ip = '203.0.113.55';

const CAMPOS = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_admin_email', 'smtp_sender_name', 'smtp_max_frequency', 'rate_limit_email_sent', 'mailer_secure_email_change_enabled', 'disable_signup', 'external_email_enabled'];
const antes = (await ger('GET', '/config/auth')).corpo;
res.configAntes = Object.fromEntries(CAMPOS.map((k) => [k, k === 'smtp_user' || k === 'smtp_admin_email' ? (antes[k] ? '<definido>' : null) : (antes[k] ?? null)]));

try {
  const p = await ger('PATCH', '/config/auth', {
    smtp_host: 'smtp.gmail.com', smtp_port: '465', smtp_user: smtp.usuario, smtp_pass: (smtp.senhaApp ?? '').replace(/\s/g, ''),
    smtp_admin_email: smtp.usuario, smtp_sender_name: 'Balcão (prova)', smtp_max_frequency: 1, rate_limit_email_sent: 30,
    mailer_secure_email_change_enabled: false
  });
  conferir('ligar SMTP do Gmail no Auth de prova', p.http === 200, `http ${p.http}`);
  if (p.http !== 200) throw new Error('PATCH do SMTP recusado');
  await aguardarAuth();
  await espera(20_000); // o health volta antes de todas as instâncias do Auth pegarem a configuração nova
  const depois = (await ger('GET', '/config/auth')).corpo;
  conferir('config lida de volta: host, porta, remetente e troca sem dupla confirmação', depois.smtp_host === 'smtp.gmail.com' && String(depois.smtp_port) === '465' && depois.smtp_admin_email === smtp.usuario && depois.mailer_secure_email_change_enabled === false && depois.disable_signup === true);

  // 1) recuperação para a caixa 1
  const senha = `Prova-${crypto.randomBytes(12).toString('base64url')}`;
  const c = await admin('POST', '/admin/users', { email: dest[0], password: senha, email_confirm: true });
  const id1 = typeof c.j.id === 'string' ? c.j.id : '';
  if (id1) criados.add(id1);
  conferir('criar conta da caixa 1 (admin, confirmada)', c.http === 200 && !!id1, `http ${c.http}`);
  const rec = await auth.recuperar(dest[0] as string, ip);
  enviados.push({ n: 1, tipo: 'recuperação de senha', caixa: provedor(0), hora: new Date().toISOString() });
  conferir(`recuperação enviada para a ${provedor(0)}`, rec, ultima);

  // 2) troca de e-mail da caixa 1 para a caixa 2 (vai só ao endereço novo)
  const e = await auth.entrar(dest[0] as string, senha, ip);
  conferir('entrar com a conta da caixa 1', e.tipo === 'ok', e.tipo);
  if (e.tipo === 'ok') {
    const t = await auth.trocarEmail(e.userId, dest[1] as string, e.acesso, ip);
    enviados.push({ n: 2, tipo: 'troca de e-mail', caixa: provedor(1), hora: new Date().toISOString() });
    conferir(`troca de e-mail enviada para a ${provedor(1)}`, t, ultima);
    await auth.sair(e.acesso);
  }
  if (id1) { conferir('apagar a conta da caixa 1', await auth.apagarUsuario(id1)); criados.delete(id1); }

  // 3) convite para as 3 caixas
  for (let i = 0; i < 3; i++) {
    await espera(1500);
    const cv = await auth.convidar(dest[i] as string, ip);
    if (cv) criados.add(cv.userId);
    enviados.push({ n: 3 + i, tipo: 'convite', caixa: provedor(i), hora: new Date().toISOString() });
    conferir(`convite enviado para a ${provedor(i)}`, !!cv, ultima);
  }
} catch (err) {
  conferir('erro inesperado', false, (err as Error).message);
} finally {
  for (const id of criados) { if (!(await auth.apagarUsuario(id))) conferir('apagar conta criada', false); }
  // Desliga o SMTP do projeto de prova (a senha de app não fica guardada lá) e devolve os limites.
  // Em duas etapas: tirar o SMTP (o que importa) e só depois devolver os outros campos.
  const off = await ger('PATCH', '/config/auth', { smtp_host: null, smtp_port: null, smtp_user: null, smtp_pass: null, smtp_admin_email: null, smtp_sender_name: null });
  await aguardarAuth().catch(() => {});
  const resto = await ger('PATCH', '/config/auth', { smtp_max_frequency: antes.smtp_max_frequency ?? 60, mailer_secure_email_change_enabled: antes.mailer_secure_email_change_enabled ?? true });
  res.devolverOutrosCampos = resto.http;
  await aguardarAuth().catch(() => {});
  const fim = (await ger('GET', '/config/auth')).corpo;
  conferir('SMTP desligado no fim (sem usuário nem host guardados)', off.http === 200 && !fim.smtp_host && !fim.smtp_user, `http ${off.http}`);
  const sobra = await admin('GET', '/admin/users?per_page=200');
  const lista = ((sobra.j.users ?? []) as { email?: string }[]).filter((u) => dest.includes(String(u.email)));
  conferir('nenhuma conta das caixas sobrou no Auth', sobra.http === 200 && lista.length === 0, { sobraram: lista.length });
}
res.enviados = enviados;
res.falhas = falhas;
const arq = path.join(DIR, `email-${rodada}.json`);
fs.writeFileSync(arq, JSON.stringify(res, null, 2));
console.log(`\n${falhas === 0 ? 'ENVIOS ACEITOS' : `${falhas} FALHA(S)`}  (${arq})`);
console.log('Conferir nas caixas (entrada ou spam), remetente "Balcão (prova)":');
for (const m of enviados) console.log(`  ${m.n}. ${m.tipo} -> ${m.caixa}`);
process.exit(falhas === 0 ? 0 : 1);
