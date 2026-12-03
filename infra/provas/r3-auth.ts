/**
 * Prova R3 (Auth real) no projeto DESCARTÁVEL `balcao-provas`, com contas fictícias `r3<rodada>.*@example.com`.
 *
 *   node infra/provas/r3-auth.ts <ref-do-projeto-de-prova>          (prova completa)
 *   node infra/provas/r3-auth.ts <ref> logs <marcador> [inícioISO]  (só procura o marcador nos logs da plataforma)
 *
 * Precisa de SUPABASE_ACCESS_TOKEN no ambiente (token da CLI, para ler e ajustar a configuração do Auth e ler os logs).
 * Chaves, senha e CA vêm de D:\Temp\balcao-provas\r2 (fora do Git) e nunca são impressas. Os links são administrativos
 * (generate_link): o envio real de e-mail é a R5. Todo usuário criado é apagado no fim, mesmo se a prova falhar no meio.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const DIR_R2 = 'D:\\Temp\\balcao-provas\\r2';
const DIR = 'D:\\Temp\\balcao-provas\\r3';
const HOST = 'aws-0-sa-east-1.pooler.supabase.com';
const ref = process.argv[2] ?? '';
const ligado = JSON.parse(fs.readFileSync(path.join(DIR_R2, 'supabase', '.temp', 'linked-project.json'), 'utf8')) as { ref?: string; name?: string };
if (!/^[a-z0-9]{20}$/.test(ref) || ligado.ref !== ref || ligado.name !== 'balcao-provas') throw new Error('recusado: só o projeto de prova "balcao-provas".');
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN ?? '';
if (!TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN ausente');
fs.mkdirSync(DIR, { recursive: true });

const URL_BASE = `https://${ref}.supabase.co`;
const GER = `https://api.supabase.com/v1/projects/${ref}`;
const brutas = JSON.parse(fs.readFileSync(path.join(DIR_R2, 'chaves.json'), 'utf8')) as { name: string; type: string; api_key: string }[];
const chave = (tipo: string) => {
  const k = brutas.find((x) => x.type === tipo)?.api_key;
  if (!k) throw new Error(`chave ${tipo} ausente`);
  return k;
};
const PUB = chave('publishable');
const SEC = chave('secret');

type Resp = { http: number; ms: number; corpo: Record<string, unknown> };
async function chamar(metodo: string, caminho: string, opc: { chave?: string; bearer?: string; corpo?: unknown; ip?: string } = {}): Promise<Resp> {
  const h: Record<string, string> = { apikey: opc.chave ?? SEC, 'Content-Type': 'application/json' };
  const bearer = opc.bearer ?? (opc.chave === undefined || opc.chave === SEC ? SEC : undefined);
  if (bearer) h.Authorization = `Bearer ${bearer}`;
  if (opc.ip) h['Sb-Forwarded-For'] = opc.ip;
  const t0 = performance.now();
  const r = await fetch(`${URL_BASE}${caminho}`, { method: metodo, headers: h, body: opc.corpo === undefined ? undefined : JSON.stringify(opc.corpo) });
  const texto = await r.text();
  const ms = performance.now() - t0;
  let corpo: Record<string, unknown>;
  try { corpo = texto ? (JSON.parse(texto) as Record<string, unknown>) : {}; } catch { corpo = { naoJson: texto.slice(0, 80) }; }
  return { http: r.status, ms, corpo };
}
/** Resumo sem segredo: só status e código de erro. */
const sem = (r: Resp) => ({ http: r.http, codigo: r.corpo.error_code ?? r.corpo.code ?? r.corpo.error ?? null });
const ger = async (metodo: string, caminho: string, corpo?: unknown) => {
  const r = await fetch(`${GER}${caminho}`, { method: metodo, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  return { http: r.status, corpo: (await r.json().catch(() => ({}))) as Record<string, unknown> };
};
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- Modo só logs ----------
async function procurarNosLogs(marcador: string, inicioIso?: string) {
  if (!/^r3[0-9a-f]{8}$/.test(marcador)) throw new Error('marcador inválido');
  // Janela de até 24 h (limite da API). Com inicioIso, confere se linhas antigas ainda existem (retenção).
  const inicio = inicioIso ? new Date(inicioIso) : new Date(Date.now() - 23 * 3600_000);
  const fim = new Date(Math.min(Date.now(), inicio.getTime() + 23 * 3600_000));
  if (Number.isNaN(inicio.getTime())) throw new Error('início inválido');
  const consulta = async (sql: string) => {
    const q = new URLSearchParams({ sql, iso_timestamp_start: inicio.toISOString(), iso_timestamp_end: fim.toISOString() });
    const r = await ger('GET', `/analytics/endpoints/logs?${q}`);
    return r.http === 200 && !r.corpo.error ? (r.corpo.result ?? r.corpo) : { http: r.http, erro: r.corpo.error ?? r.corpo.message ?? null };
  };
  // Tabela única `logs` (ClickHouse): fonte em `source`. Controle positivo: total de linhas por fonte nas últimas 23 h.
  const totalPorFonte = await consulta(`select source, count() as n from logs group by source order by source`);
  const naMensagem = await consulta(`select source, count() as n from logs where event_message ilike '%${marcador}%' group by source`);
  const nosAtributos = await consulta(`select source, count() as n from logs where toJSONString(log_attributes) ilike '%${marcador}%' group by source`);
  // Amostra do formato (sem o e-mail)
  const amostra = await consulta(`select source, event_message from logs where event_message ilike '%${marcador}%' or toJSONString(log_attributes) ilike '%${marcador}%' limit 3`);
  const linhas = Array.isArray(amostra)
    ? (amostra as { source?: string; event_message?: string }[]).map((l) => `${String(l.source)}: ${String(l.event_message ?? '').replace(/r3[0-9a-f]{8}[^"\s]*/g, '<email-de-teste>').slice(0, 400)}`)
    : amostra;
  return { totalPorFonte, naMensagem, nosAtributos, amostra: linhas };
}
if (process.argv[3] === 'logs') {
  const r = { janelaInicio: process.argv[5] ?? 'últimas 23 h', ...(await procurarNosLogs(process.argv[4] ?? '', process.argv[5])) };
  fs.writeFileSync(path.join(DIR, `r3-logs-${process.argv[4]}.json`), JSON.stringify(r, null, 2));
  console.log(JSON.stringify(r, null, 2));
  process.exit(0);
}

// ---------- Prova completa ----------
const rodada = crypto.randomBytes(4).toString('hex');
const MARCA = `r3${rodada}`;
const email = (n: string) => `${MARCA}.${n}@example.com`;
const senhaNova = () => crypto.randomBytes(18).toString('base64url');
const criados = new Set<string>();
const res: Record<string, unknown> = { data: new Date().toISOString(), marcador: MARCA };

const ca = fs.readFileSync(path.join(DIR_R2, 'supabase-ca.crt'), 'utf8');
const db = new pg.Client({ host: HOST, port: 5432, database: 'postgres', user: `postgres.${ref}`, password: fs.readFileSync(path.join(DIR_R2, 'senha-descartavel.txt'), 'utf8').trim(),
  ssl: { ca, rejectUnauthorized: true, servername: HOST } });
db.on('error', () => {});

const gerarLink = async (tipo: string, e: string) => {
  const r = await chamar('POST', '/auth/v1/admin/generate_link', { corpo: { type: tipo, email: e } });
  const u = (r.corpo.user ?? r.corpo) as { id?: string };
  const id = typeof r.corpo.id === 'string' ? r.corpo.id : u.id;
  if (r.http === 200 && id) criados.add(id);
  const th = (r.corpo.hashed_token ?? (r.corpo.properties as { hashed_token?: string } | undefined)?.hashed_token) as string | undefined;
  return { r, id, th };
};
const verificar = (tipo: string, th: string | undefined) => chamar('POST', '/auth/v1/verify', { chave: PUB, corpo: { type: tipo, token_hash: th ?? 'x' } });
const entrar = (e: string, s: string, opc: { chave?: string; ip?: string } = {}) =>
  chamar('POST', '/auth/v1/token?grant_type=password', { chave: opc.chave ?? PUB, bearer: undefined, ip: opc.ip, corpo: { email: e, password: s } });
const criarConfirmado = async (e: string, s: string) => {
  const r = await chamar('POST', '/auth/v1/admin/users', { corpo: { email: e, password: s, email_confirm: true } });
  if (typeof r.corpo.id === 'string') criados.add(r.corpo.id);
  return r;
};
async function aguardarAuth() {
  for (let i = 0; i < 60; i++) {
    const r = await fetch(`${URL_BASE}/auth/v1/health`, { headers: { apikey: PUB } }).catch(() => null);
    if (r?.ok) return;
    await espera(2000);
  }
  throw new Error('Auth não voltou depois do ajuste');
}
async function ajustar(cfg: Record<string, unknown>) {
  const r = await ger('PATCH', '/config/auth', cfg);
  if (r.http !== 200) throw new Error(`PATCH config/auth deu ${r.http}`);
  await espera(5000);
  await aguardarAuth();
}
const estat = (xs: number[]) => {
  const o = [...xs].sort((a, b) => a - b);
  const q = (p: number) => o[Math.min(o.length - 1, Math.floor(p * o.length))] ?? 0;
  return { n: o.length, mediana: Math.round(q(0.5)), p95: Math.round(q(0.95)), max: Math.round(o[o.length - 1] ?? 0), min: Math.round(o[0] ?? 0) };
};

try {
  await db.connect();

  // A. Configuração: cadastro público desligado e IP repassado pelo BFF (só com chave secreta)
  const antes = (await ger('GET', '/config/auth')).corpo;
  const CAMPOS = ['disable_signup', 'security_sb_forwarded_for_enabled', 'audit_log_disable_postgres', 'rate_limit_token_refresh', 'rate_limit_email_sent', 'rate_limit_verify', 'rate_limit_otp', 'mailer_otp_exp', 'mailer_autoconfirm', 'external_email_magic_link_disabled', 'site_url', 'uri_allow_list'];
  const foto = (c: Record<string, unknown>) => Object.fromEntries(CAMPOS.map((k) => [k, c[k] ?? null]));
  res.configAntes = foto(antes);
  res.modelosDeEmail = Object.fromEntries(Object.keys(antes).filter((k) => k.startsWith('mailer_subjects_')).map((k) => [k, antes[k]]));
  res.modelosPersonalizados = Object.keys(antes).filter((k) => k.startsWith('mailer_templates_') && k.endsWith('_content') && antes[k]).length;
  await ajustar({ disable_signup: true, security_sb_forwarded_for_enabled: true });
  res.configDepois = foto((await ger('GET', '/config/auth')).corpo);

  // B. Cadastro público recusado (chave publicável e secreta; OTP com criação)
  const ePub = email('publico');
  const contarEmail = async (e: string) => Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM auth.users WHERE email = $1`, [e])).rows[0]?.n ?? -1);
  res.cadastroPublico = {
    signupPublicavel: sem(await chamar('POST', '/auth/v1/signup', { chave: PUB, bearer: undefined, corpo: { email: ePub, password: senhaNova() } })),
    signupSecreta: sem(await chamar('POST', '/auth/v1/signup', { corpo: { email: ePub, password: senhaNova() } })),
    otpComCriacao: sem(await chamar('POST', '/auth/v1/otp', { chave: PUB, bearer: undefined, corpo: { email: ePub, create_user: true } })),
    usuariosCriados: await contarEmail(ePub),
  };

  // C. Convite, link e recuperação (links administrativos; o BFF decide o caso pelo HMAC do e-mail)
  const eA = email('a');
  const c1 = await gerarLink('invite', eA);
  const c2 = await gerarLink('invite', eA); // repetido, ainda pendente
  const linkAntigo = await verificar('invite', c1.th);
  const linkNovo = await verificar('invite', c2.th);
  const linkNovoDeNovo = await verificar('invite', c2.th);
  const confirmado = (await db.query<{ c: boolean }>(`SELECT email_confirmed_at IS NOT NULL AS c FROM auth.users WHERE id = $1`, [c1.id])).rows[0]?.c ?? null;
  const c3 = await gerarLink('invite', eA); // pendente com e-mail já confirmado
  const conclusao = await gerarLink('magiclink', eA); // link de conclusão
  const conclusaoVerif = await verificar('magiclink', conclusao.th);
  const senhaA = senhaNova();
  const definir = await chamar('PUT', `/auth/v1/admin/users/${String(c1.id)}`, { corpo: { password: senhaA } });
  const loginA = await entrar(eA, senhaA);
  const rec = await gerarLink('recovery', eA); // conta concluída
  const recVerif = await verificar('recovery', rec.th);
  const recDesconhecido = await gerarLink('recovery', email('desconhecido'));
  const conviteConcluida = await gerarLink('invite', eA);
  const idDe = (r: Resp) => ((r.corpo.user as { id?: string } | undefined)?.id ?? null);
  res.convite = {
    novo: { ...sem(c1.r), temId: Boolean(c1.id), temHash: Boolean(c1.th) },
    repetidoPendente: { ...sem(c2.r), mesmoUsuario: c2.id === c1.id, hashNovo: c2.th !== c1.th },
    linkAntigoDepoisDoRepetido: sem(linkAntigo),
    linkNovo: { ...sem(linkNovo), mesmoUsuario: idDe(linkNovo) === c1.id, abriuSessaoNoAuth: typeof linkNovo.corpo.access_token === 'string' },
    linkNovoUsadoDeNovo: sem(linkNovoDeNovo),
    emailConfirmadoDepoisDoLink: confirmado,
    conviteDePendenteConfirmado: sem(c3.r),
    linkDeConclusaoMagiclink: { ...sem(conclusao.r), verificacao: sem(conclusaoVerif), mesmoUsuario: idDe(conclusaoVerif) === c1.id },
    definirSenhaAdmin: sem(definir),
    loginComSenhaDefinida: { ...sem(loginA), mesmoUsuario: idDe(loginA) === c1.id },
    recuperacaoConcluida: { ...sem(rec.r), verificacao: sem(recVerif), mesmoUsuario: idDe(recVerif) === c1.id },
    recuperacaoDesconhecido: { ...sem(recDesconhecido.r), criouUsuario: (await contarEmail(email('desconhecido'))) > 0 },
    conviteDeContaConcluida: sem(conviteConcluida.r),
    tiposErrados: {
      conviteVerificadoComoRecuperacao: sem(await verificar('recovery', (await gerarLink('invite', email('b'))).th)),
    },
  };
  // Sessões abertas pelos links ficam no Auth: o BFF encerra cada uma (como no login)
  for (const r of [linkNovo, conclusaoVerif, recVerif, loginA]) {
    if (typeof r.corpo.access_token === 'string') await chamar('POST', '/auth/v1/logout?scope=local', { chave: PUB, bearer: r.corpo.access_token });
  }

  // D. Logout: a sessão some do banco do Auth e o refresh deixa de valer
  const eL = email('logout');
  const sL = senhaNova();
  await criarConfirmado(eL, sL);
  const lg = await entrar(eL, sL);
  const acesso = String(lg.corpo.access_token ?? '');
  const refresh = String(lg.corpo.refresh_token ?? '');
  const uid = (lg.corpo.user as { id?: string } | undefined)?.id ?? '';
  const sessoes = async () => Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM auth.sessions WHERE user_id = $1`, [uid])).rows[0]?.n ?? -1);
  const sessoesAntes = await sessoes();
  const sair = await chamar('POST', '/auth/v1/logout?scope=local', { chave: PUB, bearer: acesso });
  res.logout = {
    login: sem(lg), sessoesAntes, logout: sem(sair), sessoesDepois: await sessoes(),
    refreshDepois: sem(await chamar('POST', '/auth/v1/token?grant_type=refresh_token', { chave: PUB, bearer: undefined, corpo: { refresh_token: refresh } })),
    acessoAntigoEmUser: sem(await chamar('GET', '/auth/v1/user', { chave: PUB, bearer: acesso })),
    logoutRepetido: sem(await chamar('POST', '/auth/v1/logout?scope=local', { chave: PUB, bearer: acesso })),
  };

  // E. 20 logins de usuários diferentes em sequência (mesmo IP do PC; depois com Sb-Forwarded-For)
  const vinte = Array.from({ length: 20 }, (_, i) => ({ e: email(`login${i}`), s: senhaNova() }));
  for (const u of vinte) await criarConfirmado(u.e, u.s);
  const rodar = async (opc: (i: number) => { chave?: string; ip?: string }) => {
    const st: number[] = [];
    for (const [i, u] of vinte.entries()) {
      const r = await entrar(u.e, u.s, opc(i));
      st.push(r.http);
      if (typeof r.corpo.access_token === 'string') await chamar('POST', '/auth/v1/logout?scope=local', { chave: PUB, bearer: r.corpo.access_token });
    }
    return { ok: st.filter((x) => x === 200).length, http429: st.filter((x) => x === 429).length, outros: st.filter((x) => x !== 200 && x !== 429) };
  };
  res.vinteLogins = {
    publicavelMesmoIp: await rodar(() => ({})),
    secretaComIpRepassado: await rodar((i) => ({ chave: SEC, ip: `203.0.113.${10 + i}` })),
  };

  // E2. O limite por IP segue o Sb-Forwarded-For? Limite do /token baixado de propósito por alguns minutos
  // (a documentação: 150 por 5 min por IP, com rajada de até 30; o campo é rate_limit_token_refresh).
  const LIMITE = 5;
  try {
    await ajustar({ rate_limit_token_refresh: LIMITE });
    const u = vinte[0];
    if (!u) throw new Error('sem usuário de login');
    const ipA: number[] = [];
    for (let i = 0; i < 45; i++) { // a rajada inicial (até 30) passa antes do limite
      const r = await entrar(u.e, 'senha-errada-de-proposito', { chave: SEC, ip: '198.51.100.7' });
      ipA.push(r.http);
      if (r.http === 429) break;
    }
    const ipB = await entrar(u.e, 'senha-errada-de-proposito', { chave: SEC, ip: '198.51.100.8' });
    const ipASemCabecalhoPublicavel = await entrar(u.e, 'senha-errada-de-proposito');
    const ipAComPublicavel = await entrar(u.e, 'senha-errada-de-proposito', { chave: PUB, ip: '198.51.100.7' });
    res.limitePorIp = {
      limiteUsado: LIMITE, ipA: ipA, primeiro429Em: ipA.indexOf(429) + 1 || null,
      ipBDepois: sem(ipB), pcSemCabecalho: sem(ipASemCabecalhoPublicavel),
      cabecalhoComChavePublicavel: { ...sem(ipAComPublicavel), nota: 'chave publicável: o cabeçalho deveria ser ignorado' },
    };
  } finally {
    await ajustar({ rate_limit_token_refresh: 150 });
    res.configFinal = foto((await ger('GET', '/config/auth')).corpo);
  }

  // F. Tempos: 30 respostas por caso, intercaladas (o BFF faz 1 chamada ao Auth por caso; desconhecido não chama)
  const novos: string[] = [];
  const pendentes = Array.from({ length: 5 }, (_, i) => email(`pend${i}`));
  for (const e of pendentes) await gerarLink('invite', e);
  const tempos: Record<string, number[]> = { novo: [], pendente: [], concluido: [], desconhecidoNoAuth: [] };
  const falhas: Record<string, number[]> = { novo: [], pendente: [], concluido: [], desconhecidoNoAuth: [] };
  for (let i = 0; i < 30; i++) {
    const e = email(`novo${i}`);
    novos.push(e);
    const casos: [string, () => Promise<{ r: Resp }>][] = [
      ['novo', () => gerarLink('invite', e)],
      ['pendente', () => gerarLink('invite', pendentes[i % pendentes.length] ?? '')],
      ['concluido', () => gerarLink('recovery', vinte[i % vinte.length]?.e ?? '')],
      ['desconhecidoNoAuth', () => gerarLink('recovery', email(`nada${i}`))],
    ];
    for (const [nome, f] of i % 2 ? casos.reverse() : casos) {
      const { r } = await f();
      (tempos[nome] ?? []).push(r.ms);
      if (r.http !== 200) (falhas[nome] ?? []).push(r.http);
    }
  }
  const est = Object.fromEntries(Object.entries(tempos).map(([k, v]) => [k, estat(v)]));
  // Tempo mínimo comum: acima do pior p95 dos casos que chamam o Auth, arredondado para 50 ms, com folga de 50%.
  const piorP95 = Math.max(est.novo?.p95 ?? 0, est.pendente?.p95 ?? 0, est.concluido?.p95 ?? 0);
  const minimo = Math.ceil((piorP95 * 1.5) / 50) * 50;
  const comMinimo = (xs: number[]) => estat(xs.map((x) => Math.max(x, minimo)));
  const estMin = { novo: comMinimo(tempos.novo ?? []), pendente: comMinimo(tempos.pendente ?? []), concluido: comMinimo(tempos.concluido ?? []), desconhecido: comMinimo((tempos.novo ?? []).map(() => 0)) };
  const meds = Object.values(estMin).map((x) => x.mediana);
  res.tempos = {
    brutos: est, falhasHttp: falhas, tempoMinimoProposto: minimo,
    comTempoMinimo: estMin, diferencaMaximaDeMedianas: Math.max(...meds) - Math.min(...meds),
    nota: 'desconhecido na recuperação: o BFF não chama o Auth (0 ms + mínimo). desconhecidoNoAuth = generate_link recovery de e-mail inexistente, só referência.',
  };

  // G. Exclusão: apagar o mesmo usuário duas vezes; depois, nenhum e-mail de teste em nenhuma tabela de auth
  const umId = [...criados][0] ?? '';
  const del1 = await chamar('DELETE', `/auth/v1/admin/users/${umId}`);
  const del2 = await chamar('DELETE', `/auth/v1/admin/users/${umId}`);
  criados.delete(umId);
  res.apagarDuasVezes = { primeira: sem(del1), segunda: sem(del2) };

  const tabelas = (await db.query<{ t: string }>(`SELECT format('%I.%I', schemaname, tablename) AS t FROM pg_tables WHERE schemaname = 'auth' ORDER BY 1`)).rows.map((x) => x.t);
  const procurar = async () => {
    const achados: Record<string, number | string> = {};
    for (const t of tabelas) {
      try {
        const n = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${t} x WHERE x::text ILIKE $1`, [`%${MARCA}%`])).rows[0]?.n ?? 0);
        if (n > 0) achados[t] = n;
      } catch (e) {
        achados[t] = `sem leitura: ${(e as { code?: string }).code ?? 'erro'}`;
      }
    }
    return achados;
  };
  res.antesDaLimpeza = { tabelasAuth: tabelas.length, comEmailDeTeste: await procurar() };
  for (const id of criados) await chamar('DELETE', `/auth/v1/admin/users/${id}`);
  criados.clear();
  await espera(3000);
  res.depoisDaLimpeza = await procurar();
  res.usuariosRestantesDaRodada = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM auth.users WHERE email ILIKE $1`, [`%${MARCA}%`])).rows[0]?.n ?? -1);
  res.auditLogTotal = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM auth.audit_log_entries`)).rows[0]?.n ?? -1);
} finally {
  // Limpeza garantida: qualquer usuário da rodada que tenha sobrado
  for (const id of criados) await chamar('DELETE', `/auth/v1/admin/users/${id}`).catch(() => null);
  try {
    const sobras = await db.query<{ id: string }>(`SELECT id FROM auth.users WHERE email ILIKE $1`, [`%${MARCA}%`]);
    for (const { id } of sobras.rows) await chamar('DELETE', `/auth/v1/admin/users/${id}`).catch(() => null);
  } catch { /* sem conexão: os ids conhecidos já foram tentados acima */ }
  await db.end().catch(() => {});
  fs.writeFileSync(path.join(DIR, `r3-resultado-${MARCA}.json`), JSON.stringify(res, null, 2));
}
console.log(JSON.stringify(res, null, 2));
