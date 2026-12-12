/**
 * L9: montagem da PRODUÇÃO, por etapas idempotentes (pode repetir qualquer uma).
 *
 *   powershell -File infra\producao\com-token.ps1 node infra/producao/montar.ts <etapa> [<etapa> ...]
 *
 * Etapas: chaves, banco, api, auth, storage, funcao, segredos, site, agendador, abrir, admin, backup, conferir.
 * Atualizar o site depois de mudar o código: etapa `site` (só precisa do wrangler logado). Migração nova: etapa `banco`.
 * IA por foto (M2): salvar a chave do Gemini em gemini.txt nesta pasta de segredos e rodar `site`; depois ligar o canal "IA" no /admin.
 * (com-token.ps1 só põe o token da CLI do Supabase em SUPABASE_ACCESS_TOKEN, no processo.)
 *
 * Segredos e estado ficam FORA do Git, em D:\Backups\balcao\producao (pasta só do usuário):
 *   projeto.json (ref), senha-postgres.txt, supabase-ca.crt, chaves.json, segredos.json, admin.json, smtp.json (cópia do da R5).
 * Nada sensível é impresso. Decisão do Rafael (04/12/2026, noite): publicar já; o L9 foi feito sem a janela digitada da seção 14
 * (a senha do banco foi gerada no PC e guardada na pasta acima). Trocar a senha do banco pelo painel depois, se quiser.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { executar } from '../../scripts/migrar-nucleo.ts';
import { carregarMercado, type LinhaMercado } from '../../scripts/mercado.ts';
import type { RemotoConferido } from '../../scripts/lib/remoto.ts';
import { CONTATO_PENDENTE } from '../../apps/bff/src/textos-legais.ts';

/** Termos e Política citam o canal de contato da LGPD: sem ele preenchido, nem site nem banco sobem. */
function exigirContatoLegal(): void {
  if (CONTATO_PENDENTE) throw new Error('preencha CONTATO_PRIVACIDADE em apps/bff/src/textos-legais.ts (e o SHA-256 na 0220) antes de publicar.');
}

const RAIZ = path.resolve(import.meta.dirname, '..', '..');
const DIR = 'D:/Backups/balcao/producao';
const PROJETO_PAGES = 'balcao-numismatico';
const ORIGEM = `https://${PROJETO_PAGES}.pages.dev`;
const HOST = 'aws-0-sa-east-1.pooler.supabase.com';
const ler = <T>(arq: string): T => JSON.parse(fs.readFileSync(path.join(DIR, arq), 'utf8')) as T;
const gravar = (arq: string, v: unknown) => fs.writeFileSync(path.join(DIR, arq), JSON.stringify(v, null, 2));
const existe = (arq: string) => fs.existsSync(path.join(DIR, arq));

const { ref } = ler<{ ref: string }>('projeto.json');
if (!/^[a-z0-9]{20}$/.test(ref)) throw new Error('projeto.json sem ref');
const URL_BASE = `https://${ref}.supabase.co`;
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN ?? '';

async function ger(metodo: string, caminho: string, corpo?: unknown): Promise<{ http: number; corpo: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN ausente (rode pelo com-token.ps1)');
  const r = await fetch(`https://api.supabase.com/v1/projects/${ref}${caminho}`, {
    method: metodo, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo)
  });
  const t = await r.text();
  let j: unknown;
  try { j = t ? JSON.parse(t) : {}; } catch { j = { texto: t.slice(0, 300) }; }
  return { http: r.status, corpo: j };
}
const chaveSecreta = () => ler<{ secret: string }>('chaves.json').secret;
const espera = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const hex = (n: number) => crypto.randomBytes(n).toString('hex');
const b64 = () => crypto.randomBytes(32).toString('base64');

function sh(cmd: string, args: string[], o: { cwd?: string; permitirFalha?: boolean } = {}): { codigo: number; saida: string } {
  const r = spawnSync(cmd, args, { cwd: o.cwd ?? RAIZ, encoding: 'utf8', shell: true, windowsHide: true, env: { ...process.env, CI: '1' } });
  const saida = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  if (r.status !== 0 && !o.permitirFalha) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} falhou (${r.status}): ${saida.slice(-900)}`);
  return { codigo: r.status ?? -1, saida };
}

function clientePostgres(): pg.Client {
  const c = new pg.Client({
    host: HOST, port: 5432, database: 'postgres', user: `postgres.${ref}`, password: fs.readFileSync(path.join(DIR, 'senha-postgres.txt'), 'utf8').trim(),
    application_name: 'balcao_l9', ssl: { ca: fs.readFileSync(path.join(DIR, 'supabase-ca.crt'), 'utf8'), rejectUnauthorized: true, servername: HOST }, connectionTimeoutMillis: 20_000
  });
  c.on('error', () => {});
  return c;
}

/** Executa como balcao_app (como scripts/admin-inicial.ts), pela credencial de migração; concessão temporária desfeita no fim. */
async function comoApp(fn: (db: pg.Client) => Promise<void>): Promise<void> {
  const db = clientePostgres();
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE');
    await db.query('SET LOCAL ROLE balcao_app');
    await fn(db);
    await db.query('RESET ROLE');
    await db.query('REVOKE balcao_app FROM CURRENT_USER GRANTED BY CURRENT_USER');
    await db.query('COMMIT');
  } finally {
    await db.query('ROLLBACK').catch(() => {});
    await db.end().catch(() => {});
  }
}

// ------------------------------------------------------------------------------------------------ etapas
const etapas: Record<string, () => Promise<void>> = {
  /** Chaves novas da API (publishable + secret). As legadas (anon/service_role JWT) não são usadas pelo Balcão. */
  async chaves() {
    let l = (await ger('GET', '/api-keys?reveal=true')).corpo as { type: string; name: string; api_key: string }[];
    if (!l.some((k) => k.type === 'secret')) {
      const c = await ger('POST', '/api-keys?reveal=true', { type: 'secret', name: 'balcao_bff', description: 'BFF do Balcão (Pages)' });
      if (c.http >= 300) throw new Error(`criar chave secreta: ${c.http}`);
      l = (await ger('GET', '/api-keys?reveal=true')).corpo;
    }
    const pub = l.find((k) => k.type === 'publishable')?.api_key;
    const sec = l.find((k) => k.type === 'secret')?.api_key;
    if (!pub || !sec || !sec.startsWith('sb_secret_')) throw new Error('chaves não encontradas');
    gravar('chaves.json', { publishable: pub, secret: sec });
    console.log('chaves: ok (publishable + secret gravadas)');
  },

  /** Migrações pelo executor real (o mesmo código do db:migrar), duas vezes: a 2ª não pode aplicar nada. */
  async banco() {
    exigirContatoLegal();
    exigirGitLimpo();
    const m = clientePostgres();
    await m.connect();
    try {
      const remoto = { p: { banco: 'postgres', usuario: `postgres.${ref}` } } as unknown as RemotoConferido;
      const r1 = await executar(m, { remoto, statementTimeoutMs: 600_000, log: (s) => console.log(`  ${s}`) });
      const r2 = await executar(m, { remoto, statementTimeoutMs: 600_000 });
      console.log(`banco: ${r1.aplicadas.length} migrações aplicadas agora; 2ª rodada aplicou ${r2.aplicadas.length}`);
      if (r2.aplicadas.length) throw new Error('2ª rodada aplicou algo');
    } finally {
      await m.end().catch(() => {});
    }
  },

  /** 0510: faixas de mercado, de um arquivo privado fora do repositório (BALCAO_MERCADO ou a skill numismatica ao lado). */
  async mercado() {
    const arq = process.env.BALCAO_MERCADO ?? path.resolve(RAIZ, '../../apoio/skills/numismatica/dados/mercado.json');
    const linhas = JSON.parse(fs.readFileSync(arq, 'utf8')) as LinhaMercado[];
    let n = 0;
    await comoApp(async (db) => { n = await carregarMercado(db, linhas); });
    console.log(`mercado: ${n} faixas carregadas`);
  },

  /** Data API expõe só o schema `api` (regra da R2). */
  async api() {
    const r = await ger('PATCH', '/postgrest', { db_schema: 'api', db_extra_search_path: 'extensions', max_rows: 1000 });
    if (r.http !== 200 || r.corpo.db_schema !== 'api') throw new Error(`postgrest: ${r.http}`);
    console.log('api: Data API expõe só "api"');
  },

  /** Auth: cadastro público fechado (o BFF convida), IP repassado, SMTP do Gmail dedicado e modelos em português. */
  async auth() {
    if (!existe('smtp.json')) fs.copyFileSync('D:/Temp/balcao-provas/r5/smtp.json', path.join(DIR, 'smtp.json'));
    const smtp = ler<{ usuario: string; senhaApp: string }>('smtp.json');
    const link = (tipo: string) => `{{ .SiteURL }}/confirmar#th={{ .TokenHash }}&tipo=${tipo}`;
    const corpo = (titulo: string, texto: string, botao: string, tipo: string, rodape: string) => `<!doctype html><html lang="pt-BR"><body style="margin:0;padding:24px;background:#f6f3ee;font-family:Arial,Helvetica,sans-serif;color:#1f1a14">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;padding:28px">
<p style="margin:0 0 4px;font-size:13px;color:#7a6a55">Balcão Numismático</p>
<h1 style="margin:0 0 16px;font-size:20px">${titulo}</h1>
<p style="margin:0 0 20px;font-size:15px;line-height:1.5">${texto}</p>
<p style="margin:0 0 24px"><a href="${link(tipo)}" style="display:inline-block;background:#1f1a14;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-size:15px">${botao}</a></p>
<p style="margin:0 0 8px;font-size:13px;color:#5c5046;line-height:1.5">${rodape}</p>
<p style="margin:0;font-size:12px;color:#7a6a55;line-height:1.5">Se o botão não abrir, copie este endereço no navegador:<br>${link(tipo)}</p>
</div></body></html>`;
    const cfg = {
      site_url: ORIGEM,
      uri_allow_list: `${ORIGEM}/confirmar`,
      disable_signup: true,
      external_email_enabled: true,
      mailer_autoconfirm: false,
      mailer_otp_exp: 3600, // os e-mails dizem "vale por 1 hora"
      security_sb_forwarded_for_enabled: true,
      mailer_secure_email_change_enabled: false,
      smtp_host: 'smtp.gmail.com', smtp_port: '465', smtp_user: smtp.usuario, smtp_pass: smtp.senhaApp.replace(/\s/g, ''),
      smtp_admin_email: smtp.usuario, smtp_sender_name: 'Balcão Numismático', smtp_max_frequency: 1, rate_limit_email_sent: 30,
      mailer_subjects_invite: 'Conclua seu cadastro no Balcão Numismático',
      mailer_templates_invite_content: corpo('Conclua seu cadastro', 'Recebemos um pedido de cadastro com este e-mail. Para criar sua senha e começar a anunciar, toque no botão abaixo.', 'Concluir cadastro', 'convite', 'O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu o cadastro, ignore este e-mail.'),
      mailer_subjects_magic_link: 'Conclua seu cadastro no Balcão Numismático',
      mailer_templates_magic_link_content: corpo('Conclua seu cadastro', 'Seu cadastro ainda não foi concluído. Para criar sua senha, toque no botão abaixo.', 'Concluir cadastro', 'convite', 'O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu, ignore este e-mail.'),
      mailer_subjects_recovery: 'Crie uma nova senha no Balcão Numismático',
      mailer_templates_recovery_content: corpo('Nova senha', 'Recebemos um pedido para trocar a senha da sua conta. Para criar uma nova, toque no botão abaixo.', 'Criar nova senha', 'recuperacao', 'O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu, ignore este e-mail: sua senha continua a mesma.'),
      mailer_subjects_email_change: 'Confirme seu novo e-mail no Balcão Numismático',
      mailer_templates_email_change_content: corpo('Confirme o novo e-mail', 'Pediram para usar este endereço numa conta do Balcão Numismático. Para confirmar a troca, toque no botão abaixo.', 'Confirmar novo e-mail', 'troca_email', 'O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu, ignore este e-mail.'),
      mailer_subjects_confirmation: 'Confirme seu e-mail no Balcão Numismático',
      mailer_templates_confirmation_content: corpo('Confirme seu e-mail', 'Para confirmar este endereço, toque no botão abaixo.', 'Confirmar e-mail', 'convite', 'Se você não pediu, ignore este e-mail.')
    };
    const r = await ger('PATCH', '/config/auth', cfg);
    if (r.http !== 200) throw new Error(`config/auth: ${r.http} ${JSON.stringify(r.corpo).slice(0, 300)}`);
    const d = (await ger('GET', '/config/auth')).corpo;
    const ok = d.disable_signup === true && d.security_sb_forwarded_for_enabled === true && d.site_url === ORIGEM && d.smtp_host === 'smtp.gmail.com'
      && d.mailer_secure_email_change_enabled === false && String(d.mailer_templates_recovery_content).includes('tipo=recuperacao');
    if (!ok) throw new Error('config/auth não ficou como pedido');
    console.log('auth: cadastro público fechado, IP repassado, SMTP Gmail e 5 modelos em português');
  },

  /** Bucket privado `fotos`. */
  async storage() {
    const sec = chaveSecreta();
    const cab = { apikey: sec, authorization: `Bearer ${sec}`, 'content-type': 'application/json' };
    const r = await fetch(`${URL_BASE}/storage/v1/bucket`, { method: 'POST', headers: cab, body: JSON.stringify({ id: 'fotos', name: 'fotos', public: false }) });
    const t = await r.text();
    if (!r.ok && !/already exists|Duplicate/i.test(t)) throw new Error(`bucket: ${r.status} ${t.slice(0, 200)}`);
    const b = (await (await fetch(`${URL_BASE}/storage/v1/bucket/fotos`, { headers: cab })).json()) as { public?: boolean };
    if (b.public !== false) throw new Error('bucket fotos não está privado');
    console.log('storage: bucket "fotos" privado');
  },

  /** Função `processar-foto` (v2, com o pacote packages/foto) e o segredo PROCESSADOR_HMAC. */
  async funcao() {
    const seg = segredos();
    const deploy = path.join('D:/Temp/balcao-producao', 'deploy');
    const fn = path.join(deploy, 'supabase', 'functions', 'processar-foto');
    fs.rmSync(deploy, { recursive: true, force: true });
    fs.mkdirSync(path.join(fn, 'foto'), { recursive: true });
    const orig = path.join(RAIZ, 'infra', 'supabase', 'functions', 'processar-foto');
    fs.copyFileSync(path.join(orig, 'index.ts'), path.join(fn, 'index.ts'));
    const deno = JSON.parse(fs.readFileSync(path.join(orig, 'deno.json'), 'utf8')) as { imports: Record<string, string> };
    for (const [nome, alvo] of Object.entries(deno.imports)) {
      if (!alvo.startsWith('.')) continue;
      const a = path.resolve(orig, alvo);
      const destino = path.join(fn, 'foto', path.basename(a));
      fs.copyFileSync(a, destino);
      deno.imports[nome] = `./foto/${path.basename(a)}`;
    }
    // dependências internas do pacote (ex.: processar.ts importa ./assinatura.ts, a v2 do A20)
    const src = path.join(RAIZ, 'packages', 'foto', 'src');
    for (const a of fs.readdirSync(src)) if (/\.ts$/.test(a) && !/\.test\.ts$/.test(a)) fs.copyFileSync(path.join(src, a), path.join(fn, 'foto', a));
    fs.writeFileSync(path.join(fn, 'deno.json'), JSON.stringify(deno, null, 2));
    fs.writeFileSync(path.join(deploy, 'supabase', 'config.toml'), `project_id = "balcao"\n\n[functions.processar-foto]\nverify_jwt = false\n`);
    const env = path.join(deploy, 'segredo.env');
    fs.writeFileSync(env, `PROCESSADOR_HMAC=${seg.PROCESSADOR_HMAC}\n`);
    try { sh('npx.cmd', ['supabase', 'secrets', 'set', '--env-file', env, `--project-ref=${ref}`, '--yes']); } finally { fs.rmSync(env, { force: true }); }
    sh('npx.cmd', ['supabase', 'functions', 'deploy', 'processar-foto', '--use-api', '--no-verify-jwt', `--project-ref=${ref}`, '--workdir', deploy, '--yes']);
    console.log('funcao: processar-foto publicada');
  },

  async segredos() {
    segredos();
    console.log('segredos: ok (gerados uma vez, guardados fora do Git)');
  },

  /** Projeto Pages, variáveis (todas como segredo) e publicação do build atual (web + _worker.js real). */
  async site() {
    exigirContatoLegal();
    const seg = segredos();
    const ch = ler<{ publishable: string; secret: string }>('chaves.json');
    exigirGitLimpo();
    const commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: RAIZ, encoding: 'utf8' }).trim();
    const env: Record<string, string> = {
      AMBIENTE: 'producao', SITE_ORIGIN: ORIGEM, VERSAO: commit, SUPABASE_URL: URL_BASE, SUPABASE_PUBLISHABLE_KEY: ch.publishable, SUPABASE_SECRET_KEY: ch.secret,
      LIMITE_HMAC_CHAVE: seg.LIMITE_HMAC_CHAVE, TICK_HMAC: seg.TICK_HMAC, MIDIA_HMAC_CHAVE: seg.MIDIA_HMAC_CHAVE,
      EMAIL_HMAC_CHAVES: seg.EMAIL_HMAC_CHAVES, EMAIL_CIFRA_CHAVES: seg.EMAIL_CIFRA_CHAVES, CONTATO_CHAVES: seg.CONTATO_CHAVES, TELEFONE_HMAC_CHAVES: seg.TELEFONE_HMAC_CHAVES,
      PROCESSADOR_HMAC: seg.PROCESSADOR_HMAC, BACKUP_HMAC: seg.BACKUP_HMAC, BACKUP_NOMES_HMAC: seg.BACKUP_NOMES_HMAC
    };
    // M2: chave do Gemini (AI Studio da conta dedicada, sem faturamento) em gemini.txt, fora do Git. Sem o arquivo, a IA fica indisponível.
    if (existe('gemini.txt')) {
      const chave = fs.readFileSync(path.join(DIR, 'gemini.txt'), 'utf8').trim();
      if (!/^[A-Za-z0-9_.-]{30,120}$/.test(chave)) throw new Error('gemini.txt: a chave não tem o formato esperado (AIza... ou AQ....)');
      env.GOOGLE_GEMINI_API_KEY = chave;
      console.log('site: IA por foto com chave (ligar o canal "IA" no /admin)');
    } else console.log('site: sem gemini.txt; a chave antiga, se houver, é apagada abaixo');
    // M3: chave própria da VM do robô (robo-hmac.txt) e o número público do chip (whatsapp-numero.txt, só dígitos com 55). Sem eles, robô 503 e sem link.
    if (existe('robo-hmac.txt')) {
      const k = fs.readFileSync(path.join(DIR, 'robo-hmac.txt'), 'utf8').trim();
      if (!/^[A-Za-z0-9_-]{43,128}$/.test(k)) throw new Error('robo-hmac.txt fora do formato');
      env.ROBO_HMAC = k;
    }
    if (existe('whatsapp-numero.txt')) {
      const n = fs.readFileSync(path.join(DIR, 'whatsapp-numero.txt'), 'utf8').replace(/\D/g, '');
      if (!/^55\d{10,11}$/.test(n)) throw new Error('whatsapp-numero.txt: use só dígitos com 55 e DDD');
      env.WHATSAPP_ROBO_NUMERO = n;
    }
    // M4: página do Facebook. facebook-pagina-id.txt (só dígitos) e facebook-token.txt (token de PÁGINA, de longa duração).
    // Os dois ou nenhum: sem eles o canal fica "aguardando credencial" e nada tenta publicar.
    if (existe('facebook-pagina-id.txt') || existe('facebook-token.txt')) {
      if (!existe('facebook-pagina-id.txt') || !existe('facebook-token.txt')) throw new Error('Facebook: faltam facebook-pagina-id.txt ou facebook-token.txt (são os dois juntos)');
      const id = fs.readFileSync(path.join(DIR, 'facebook-pagina-id.txt'), 'utf8').replace(/\D/g, '');
      const tk = fs.readFileSync(path.join(DIR, 'facebook-token.txt'), 'utf8').trim();
      if (!/^\d{5,25}$/.test(id)) throw new Error('facebook-pagina-id.txt: só os dígitos do identificador da página');
      if (!/^[A-Za-z0-9_-]{40,600}$/.test(tk)) throw new Error('facebook-token.txt fora do formato (cole só o token, sem espaços)');
      env.FACEBOOK_PAGINA_ID = id;
      env.FACEBOOK_TOKEN = tk;
    }
    // 0480: chave da API do Numista (plano grátis, a mesma da ferramenta da loja) em numista.txt ou, sem o arquivo, na variável
    // NUMISTA_API_KEY desta máquina (a da ferramenta). Sem nenhuma das duas, sem ficha técnica automática.
    {
      const k = (existe('numista.txt') ? fs.readFileSync(path.join(DIR, 'numista.txt'), 'utf8') : process.env.NUMISTA_API_KEY ?? '').trim();
      if (k && !/^[A-Za-z0-9]{20,100}$/.test(k)) throw new Error('chave do Numista fora do formato (numista.txt ou NUMISTA_API_KEY: só a chave)');
      if (k) env.NUMISTA_API_KEY = k;
      else console.log('site: sem chave do Numista; a ficha técnica automática fica desligada');
    }
    const pasta = 'D:/Temp/balcao-producao/site';
    sh('npm.cmd', ['run', 'build']);
    fs.rmSync(pasta, { recursive: true, force: true });
    fs.cpSync(path.join(RAIZ, 'apps', 'web', 'dist'), pasta, { recursive: true });
    for (const a of ['_worker.js', '_routes.json']) fs.copyFileSync(path.join(RAIZ, 'apps', 'bff', 'dist', a), path.join(pasta, a));
    const arquivos = (fs.readdirSync(pasta, { recursive: true }) as string[]).map((n) => n.split(path.sep).join('/'));
    const proibido = arquivos.find((n) => /(^|\/)(\.env|.*\.pem|.*\.key|package(-lock)?\.json|node_modules\/|src\/)/.test(n) || /\.map$/.test(n));
    if (proibido) throw new Error(`arquivo que não deveria ser publicado: ${proibido}`);
    const cwd = 'D:/Temp/balcao-producao';
    const criado = sh('npx.cmd', ['wrangler', 'pages', 'project', 'create', PROJETO_PAGES, '--production-branch=main', '--force'], { cwd, permitirFalha: true });
    if (criado.codigo !== 0 && !/already exists|8000002/i.test(criado.saida)) throw new Error(`criar projeto Pages: ${criado.saida.slice(-400)}`);
    const arqEnv = path.join(cwd, 'env.json');
    fs.writeFileSync(arqEnv, JSON.stringify(env));
    try { sh('npx.cmd', ['wrangler', 'pages', 'secret', 'bulk', arqEnv, `--project-name=${PROJETO_PAGES}`], { cwd }); } finally { fs.rmSync(arqEnv, { force: true }); }
    // sem gemini.txt: tirar a chave que tenha ficado no Pages (falha = não existia)
    if (!env.GOOGLE_GEMINI_API_KEY) sh('npx.cmd', ['wrangler', 'pages', 'secret', 'delete', 'GOOGLE_GEMINI_API_KEY', `--project-name=${PROJETO_PAGES}`], { cwd, permitirFalha: true });
    if (!env.NUMISTA_API_KEY) sh('npx.cmd', ['wrangler', 'pages', 'secret', 'delete', 'NUMISTA_API_KEY', `--project-name=${PROJETO_PAGES}`], { cwd, permitirFalha: true });
    const dep = sh('npx.cmd', ['wrangler', 'pages', 'deploy', pasta, `--project-name=${PROJETO_PAGES}`, '--branch=main', '--commit-dirty=false', `--commit-message=producao-${commit}`], { cwd });
    if (!/Deployment complete|Success/i.test(dep.saida)) throw new Error(`publicação sem confirmação: ${dep.saida.slice(-400)}`);
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${ORIGEM}/api/saude`).catch(() => null);
      if (r?.status === 200 && ((await r.json()) as { versao?: string }).versao === commit) { console.log(`site: no ar em ${ORIGEM} (versão ${commit})`); return; }
      await espera(3000);
    }
    throw new Error('o site não respondeu /api/saude com a versão nova');
  },

  /** Worker agendador com o cron de 1 minuto (chama /interno/tick assinado). Backup pelo GitHub só com GITHUB_DISPATCH_TOKEN. */
  async agendador() {
    const seg = segredos();
    const dir = path.join(RAIZ, 'apps', 'agendador');
    const toml = path.join(dir, 'wrangler.toml');
    fs.writeFileSync(toml, fs.readFileSync(path.join(dir, 'wrangler.toml.exemplo'), 'utf8').replace(/# \[triggers\]\r?\n# crons = \["\* \* \* \* \*"\]/, '[triggers]\ncrons = ["* * * * *"]'));
    try {
      if (!fs.readFileSync(toml, 'utf8').includes('\n[triggers]')) throw new Error('cron não ligado no wrangler.toml');
      sh('npx.cmd', ['wrangler', 'deploy'], { cwd: dir });
      const arqEnv = path.join('D:/Temp/balcao-producao', 'env-agendador.json');
      fs.writeFileSync(arqEnv, JSON.stringify({ BFF_URL: ORIGEM, TICK_HMAC: seg.TICK_HMAC }));
      try { sh('npx.cmd', ['wrangler', 'secret', 'bulk', arqEnv], { cwd: dir }); } finally { fs.rmSync(arqEnv, { force: true }); }
    } finally {
      fs.rmSync(toml, { force: true });
    }
    console.log('agendador: publicado com cron a cada minuto');
  },

  /** Abre o envio de e-mails (cadastro): teto diário 100 (Gmail aceita ~500/dia; o Auth limita 30/h). Ajustável no painel admin. */
  async abrir() {
    await comoApp(async (db) => { await db.query("UPDATE balcao.config SET valor = '100'::jsonb WHERE chave = 'email_teto_dia'"); });
    console.log('abrir: email_teto_dia = 100');
  },

  /**
   * Primeiro administrador: o e-mail da conta Google dedicada (smtp.json). Cadastro pelo site real; o link sai por geração
   * administrativa (não precisa abrir a caixa) e a senha gerada fica em admin.json.
   */
  async admin() {
    const smtp = ler<{ usuario: string }>('smtp.json');
    const sec = chaveSecreta();
    const senha = existe('admin.json') ? ler<{ senha: string }>('admin.json').senha : `${crypto.randomBytes(12).toString('base64url')}a9`;
    gravar('admin.json', { email: smtp.usuario, senha });
    const ACEITES = { termos: 'rascunho-1', privacidade: 'rascunho-1' };
    const nome = 'Rafael';
    const http = async (metodo: string, caminho: string, o: { corpo?: unknown; cookie?: string; csrf?: string } = {}) => {
      const h = new Headers({ origin: ORIGEM, 'content-type': 'application/json' });
      if (o.cookie) h.set('cookie', o.cookie);
      if (o.csrf) h.set('x-csrf', o.csrf);
      const r = await fetch(`${ORIGEM}${caminho}`, { method: metodo, headers: h, body: o.corpo === undefined ? undefined : JSON.stringify(o.corpo), redirect: 'manual' });
      const t = await r.text();
      let j: any = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
      try { j = JSON.parse(t); } catch { /* vazio */ }
      return { status: r.status, j, cookie: /__Host-[^=]+=[^;]+/.exec(r.headers.get('set-cookie') ?? '')?.[0] ?? '' };
    };
    let ent = await http('POST', '/api/auth/login', { corpo: { email: smtp.usuario, senha } });
    if (ent.status !== 200) {
      const cad = await http('POST', '/api/auth/cadastro', { corpo: { email: smtp.usuario, nome, uf: 'MG', aceites: ACEITES, maioridade: true } });
      if (cad.status !== 202) throw new Error(`cadastro: ${cad.status} ${JSON.stringify(cad.j).slice(0, 200)}`);
      await espera(2000);
      const g = await fetch(`${URL_BASE}/auth/v1/admin/generate_link`, { method: 'POST', headers: { apikey: sec, authorization: `Bearer ${sec}`, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'invite', email: smtp.usuario }) });
      const gj = (await g.json()) as { hashed_token?: string; properties?: { hashed_token?: string } };
      const th = gj.hashed_token ?? gj.properties?.hashed_token;
      if (!th) throw new Error(`generate_link: ${g.status}`);
      const conf = await http('POST', '/api/auth/confirmar', { corpo: { token_hash: th, tipo: 'convite' } });
      if (conf.status !== 200) throw new Error(`confirmar: ${conf.status} ${JSON.stringify(conf.j).slice(0, 200)}`);
      const conc = await http('POST', '/api/auth/concluir', { cookie: conf.cookie, corpo: { nome, uf: 'MG', senha, aceites: ACEITES, maioridade: true } });
      if (conc.status !== 201) throw new Error(`concluir: ${conc.status} ${JSON.stringify(conc.j).slice(0, 200)}`);
      ent = await http('POST', '/api/auth/login', { corpo: { email: smtp.usuario, senha } });
      if (ent.status !== 200) throw new Error(`login: ${ent.status}`);
    }
    const id = ent.j.conta?.id as string;
    await comoApp(async (db) => {
      const r = (await db.query<{ r: { status: number } }>('SELECT interno.admin_inicial($1::uuid, $2) AS r', [id, 'CRIAR_ADMIN_INICIAL'])).rows[0]?.r;
      // 201 = criado agora; 409 = já existe um admin (repetição da etapa)
      if (r?.status !== 201 && r?.status !== 409) throw new Error(`admin_inicial respondeu ${String(r?.status)}`);
      console.log(`admin: admin_inicial respondeu ${r.status}`);
    });
    gravar('admin.json', { email: smtp.usuario, senha, conta_id: id });
    console.log('admin: conta pronta (e-mail e senha em admin.json)');
  },

  /**
   * Backup (GitHub Actions, ambiente protegido `backup`, só o ramo `producao`): senha do papel balcao_backup, par de chaves age
   * (a PRIVADA fica só em age-chave-privada.txt, para guardar offline), prazos das credenciais e os segredos do ambiente.
   */
  async backup() {
    const REPO = 'rafadjek/balcao-numismatico';
    const seg = segredos();
    // 1. senha do papel de backup (LOGIN já vem da 0100)
    if (!existe('backup-db.txt')) fs.writeFileSync(path.join(DIR, 'backup-db.txt'), crypto.randomBytes(30).toString('base64url'));
    const senhaBackup = fs.readFileSync(path.join(DIR, 'backup-db.txt'), 'utf8').trim();
    const m = clientePostgres();
    await m.connect();
    try {
      await m.query(`ALTER ROLE balcao_backup LOGIN PASSWORD ${m.escapeLiteral(senhaBackup)}`);
      // prazos: Drive (app publicado, escopo drive.file; reconfirmar em 6 meses) e token do disparo (ainda não criado: data-limite)
      const dono = (await m.query<{ d: string }>(`SELECT pg_get_userbyid(relowner) AS d FROM pg_class WHERE oid = 'balcao.operacao'::regclass`)).rows[0]?.d as string;
      await m.query('BEGIN');
      await m.query(`GRANT ${m.escapeIdentifier(dono)} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
      await m.query(`SET LOCAL ROLE ${m.escapeIdentifier(dono)}`);
      await m.query(`UPDATE balcao.operacao SET prazo_oauth_drive = COALESCE(prazo_oauth_drive, '2027-06-04T12:00:00Z'),
        prazo_token_disparo = COALESCE(prazo_token_disparo, '2027-01-04T12:00:00Z'), alterada_em = clock_timestamp() WHERE id`);
      await m.query('RESET ROLE');
      await m.query(`REVOKE ${m.escapeIdentifier(dono)} FROM CURRENT_USER GRANTED BY CURRENT_USER`);
      await m.query('COMMIT');
    } finally {
      await m.query('ROLLBACK').catch(() => {});
      await m.end().catch(() => {});
    }
    // 2. par de chaves age
    if (!existe('age-chave-privada.txt')) {
      const age = await import('age-encryption');
      const id = await age.generateIdentity();
      fs.writeFileSync(path.join(DIR, 'age-chave-privada.txt'), `${id}\n`);
      fs.writeFileSync(path.join(DIR, 'age-chave-publica.txt'), `${await age.identityToRecipient(id)}\n`);
    }
    const publica = fs.readFileSync(path.join(DIR, 'age-chave-publica.txt'), 'utf8').trim();
    // 3. ambiente protegido: só o ramo producao
    const gh = (args: string[], entrada?: string) => {
      const r = spawnSync('gh', args, { cwd: RAIZ, encoding: 'utf8', input: entrada, windowsHide: true });
      if (r.status !== 0) throw new Error(`gh ${args.slice(0, 3).join(' ')}: ${(r.stderr ?? '').slice(-300)}`);
      return r.stdout ?? '';
    };
    gh(['api', '-X', 'PUT', `repos/${REPO}/environments/backup`, '--input', '-'], JSON.stringify({ deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }));
    const pol = JSON.parse(gh(['api', `repos/${REPO}/environments/backup/deployment-branch-policies`])) as { branch_policies: { name: string }[] };
    if (!pol.branch_policies.some((p) => p.name === 'producao')) gh(['api', '-X', 'POST', `repos/${REPO}/environments/backup/deployment-branch-policies`, '-f', 'name=producao', '-f', 'type=branch']);
    const ser = {
      BACKUP_DATABASE_URL: `postgresql://balcao_backup.${ref}:${senhaBackup}@${HOST}:5432/postgres`,
      SUPABASE_CA_CERT: fs.readFileSync(path.join(DIR, 'supabase-ca.crt'), 'utf8'),
      BACKUP_HMAC: seg.BACKUP_HMAC as string,
      BFF_URL: ORIGEM,
      RCLONE_CONFIG: fs.readFileSync(path.join(DIR, 'rclone.conf'), 'utf8'),
      AGE_DESTINATARIO_PUBLICO: publica
    };
    for (const [k, v] of Object.entries(ser)) gh(['secret', 'set', k, '--env', 'backup', '--repo', REPO], v);
    gh(['variable', 'set', 'BACKUP_ALVO', '--env', 'backup', '--repo', REPO, '--body', 'balcao:balcao-backup-producao']);
    console.log('backup: papel com senha, chaves age, prazos e ambiente "backup" (só producao) com 6 segredos');
  },

  /**
   * Senha de disparo do backup diário (token fino do GitHub: só o repositório, Actions leitura e escrita), também para a
   * renovação. Lê `disparo-token.txt`, instala no Worker agendador e grava a data de vencimento para os avisos do painel.
   * Data: DISPARO_VENCE=AAAA-MM-DD; sem ela, 1 ano a partir de hoje (o token pode não vencer; a data vira lembrete de troca).
   */
  async disparo() {
    const REPO = 'rafadjek/balcao-numismatico';
    const token = fs.readFileSync(path.join(DIR, 'disparo-token.txt'), 'utf8').trim();
    if (!/^github_pat_[A-Za-z0-9_]{20,280}$/.test(token)) throw new Error('disparo-token.txt não parece um token fino do GitHub (github_pat_...)');
    const pedida = process.env.DISPARO_VENCE;
    const vence = pedida ? new Date(`${pedida}T12:00:00Z`) : new Date(Date.now() + 365 * 86_400_000);
    const valida = !pedida || (/^\d{4}-\d{2}-\d{2}$/.test(pedida) && !Number.isNaN(vence.getTime()) && vence.toISOString().slice(0, 10) === pedida);
    if (!valida || vence.getTime() < Date.now() + 31 * 86_400_000 || vence.getTime() > Date.now() + 367 * 86_400_000) {
      throw new Error('DISPARO_VENCE deve ser uma data real AAAA-MM-DD entre 31 dias e 1 ano a partir de hoje');
    }
    const h = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'balcao-montar' };
    const wf = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/backup.yml`, { headers: h });
    await wf.arrayBuffer();
    if (wf.status !== 200) throw new Error(`o token não enxerga o backup.yml (${wf.status})`);
    const arqEnv = path.join('D:/Temp/balcao-producao', 'env-disparo.json');
    fs.writeFileSync(arqEnv, JSON.stringify({ GITHUB_DISPATCH_TOKEN: token, GITHUB_REPO: REPO }));
    try { sh('npx.cmd', ['wrangler', 'secret', 'bulk', arqEnv, '--name', 'balcao-agendador'], { cwd: path.join(RAIZ, 'apps', 'agendador') }); } finally { fs.rmSync(arqEnv, { force: true }); }
    const m = clientePostgres();
    await m.connect();
    try {
      const dono = (await m.query<{ d: string }>(`SELECT pg_get_userbyid(relowner) AS d FROM pg_class WHERE oid = 'balcao.operacao'::regclass`)).rows[0]?.d as string;
      await m.query('BEGIN');
      await m.query(`GRANT ${m.escapeIdentifier(dono)} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
      await m.query(`SET LOCAL ROLE ${m.escapeIdentifier(dono)}`);
      await m.query('UPDATE balcao.operacao SET prazo_token_disparo = $1, alterada_em = clock_timestamp() WHERE id', [vence.toISOString()]);
      await m.query('RESET ROLE');
      await m.query(`REVOKE ${m.escapeIdentifier(dono)} FROM CURRENT_USER GRANTED BY CURRENT_USER`);
      await m.query('COMMIT');
    } finally {
      await m.query('ROLLBACK').catch(() => {});
      await m.end().catch(() => {});
    }
    console.log(`disparo: token instalado no agendador; aviso de troca marcado para ${vence.toISOString().slice(0, 10)}`);
  },

  /** Conferência rápida do que está no ar. */
  async conferir() {
    const rotas = ['/', '/api/saude', '/buscar', '/api/anuncios', '/robots.txt', '/nao-existe-xyz'];
    for (const r of rotas) {
      const x = await fetch(`${ORIGEM}${r}`, { redirect: 'manual' });
      console.log(`${r} -> ${x.status}${r === '/api/saude' ? ` ${(await x.text()).slice(0, 200)}` : ''}`);
    }
  }
};

/** Publicar e migrar só a partir de um commit salvo (o site leva o número do commit). */
function exigirGitLimpo(): void {
  const s = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: RAIZ, encoding: 'utf8' }).trim();
  if (s) throw new Error('há alterações não salvas no Git: faça o commit antes de publicar ou migrar.');
}

interface Segredos { [k: string]: string }
function segredos(): Segredos {
  if (!existe('segredos.json')) {
    // Produção já montada (chaves.json existe) e sem segredos.json = pasta copiada pela metade. Gerar chaves novas
    // trocaria as do site e deixaria ilegíveis os e-mails e contatos já cifrados: recusa.
    if (existe('chaves.json')) throw new Error('segredos.json ausente em uma produção já montada: copie a pasta inteira de D:/Backups/balcao/producao; nunca gere chaves novas aqui.');
    gravar('segredos.json', {
      LIMITE_HMAC_CHAVE: hex(32), TICK_HMAC: hex(32), MIDIA_HMAC_CHAVE: hex(32), PROCESSADOR_HMAC: hex(32), BACKUP_HMAC: hex(32), BACKUP_NOMES_HMAC: hex(32),
      EMAIL_HMAC_CHAVES: `1:${hex(32)}`, EMAIL_CIFRA_CHAVES: `1:${b64()}`, CONTATO_CHAVES: `1:${b64()}`, TELEFONE_HMAC_CHAVES: `1:${hex(32)}`
    });
  }
  return ler<Segredos>('segredos.json');
}

const pedidas = process.argv.slice(2);
if (!pedidas.length || pedidas.some((e) => !(e in etapas))) throw new Error(`uso: montar.ts <etapa>... (${Object.keys(etapas).join(', ')})`);
fs.mkdirSync('D:/Temp/balcao-producao', { recursive: true });
for (const e of pedidas) {
  console.log(`\n== ${e} ==`);
  await (etapas[e] as () => Promise<void>)();
}
