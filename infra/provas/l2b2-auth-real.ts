/**
 * L2B2: o adaptador REAL (apps/bff/src/auth-supabase.ts) contra o Auth do projeto DESCARTÁVEL `balcao-provas`.
 * Só contas fictícias `l2b2-<rodada>-*@example.com`, apagadas no fim mesmo se algo falhar. Chaves fora do Git
 * (D:\Temp\balcao-provas\r2\chaves.json, gerado com `npx supabase projects api-keys`). Nada sensível é impresso.
 * Envio real de e-mail (convite, recuperação, troca de e-mail) fica para a R5: aqui os links vêm do generate_link.
 * Uso: node infra/provas/l2b2-auth-real.ts <ref>
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { criarAuthSupabase } from '../../apps/bff/src/auth-supabase.ts';

const DIR_R2 = 'D:\\Temp\\balcao-provas\\r2';
const ref = process.argv[2] ?? '';
const ligado = JSON.parse(fs.readFileSync(path.join(DIR_R2, 'supabase', '.temp', 'linked-project.json'), 'utf8')) as { ref?: string; name?: string };
if (!/^[a-z0-9]{20}$/.test(ref) || ligado.ref !== ref || ligado.name !== 'balcao-provas') throw new Error('recusado: só o projeto de prova "balcao-provas".');
const chaves = JSON.parse(fs.readFileSync(path.join(DIR_R2, 'chaves.json'), 'utf8')) as { type: string; api_key: string }[];
const SEC = chaves.find((k) => k.type === 'secret')?.api_key ?? '';
const URL_BASE = `https://${ref}.supabase.co`;
const auth = criarAuthSupabase({ url: URL_BASE, chaveSecreta: SEC });

const rodada = crypto.randomBytes(4).toString('hex');
const email = (n: string) => `l2b2-${rodada}-${n}@example.com`;
const senha = () => `Prova-${crypto.randomBytes(12).toString('base64url')}`;
const criados: string[] = [];
const admin = async (metodo: string, caminho: string, corpo?: unknown) => {
  const r = await fetch(`${URL_BASE}/auth/v1${caminho}`, { method: metodo, headers: { apikey: SEC, authorization: `Bearer ${SEC}`, 'content-type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  const t = await r.text();
  return { http: r.status, j: (t ? JSON.parse(t) : {}) as Record<string, unknown> };
};
const link = async (tipo: string, e: string) => {
  const r = await admin('POST', '/admin/generate_link', { type: tipo, email: e });
  const id = String(r.j.id ?? (r.j.user as { id?: string } | undefined)?.id ?? '');
  if (id && !criados.includes(id)) criados.push(id);
  return { http: r.http, id, th: String(r.j.hashed_token ?? '') };
};

const res: Record<string, unknown> = { rodada, quando: new Date().toISOString() };
let falhas = 0;
const conferir = (nome: string, ok: boolean, obs: unknown = '') => { res[nome] = { ok, obs }; if (!ok) falhas++; console.log(`${ok ? 'OK  ' : 'FALHOU'} ${nome} ${typeof obs === 'string' ? obs : JSON.stringify(obs)}`); };

try {
  // conta concluída
  const s1 = senha();
  const c = await admin('POST', '/admin/users', { email: email('conta'), password: s1, email_confirm: true });
  const id = String(c.j.id);
  criados.push(id);
  conferir('criar conta (admin)', c.http === 200);

  const ip = '203.0.113.77';
  const e1 = await auth.entrar(email('conta'), s1, ip);
  conferir('entrar com senha certa = ok e mesmo usuário', e1.tipo === 'ok' && e1.userId === id);
  const e2 = await auth.entrar(email('conta'), 'senha-errada-123456', ip);
  conferir('senha errada = recusada (conta no limite)', e2.tipo === 'recusada', e2);
  if (e1.tipo === 'ok') {
    conferir('sair = true', await auth.sair(e1.acesso));
    conferir('sair de novo (403 session_not_found) = true', await auth.sair(e1.acesso));
    const u = await fetch(`${URL_BASE}/auth/v1/user`, { headers: { apikey: SEC, authorization: `Bearer ${e1.acesso}` } });
    conferir('token antigo não vale mais em /user', u.status === 403 || u.status === 401, u.status);
  }

  conferir('usuario(id) devolve o e-mail', (await auth.usuario(id))?.email === email('conta'));
  const s2 = senha();
  conferir('definirSenha = true', await auth.definirSenha(id, s2));
  const e3 = await auth.entrar(email('conta'), s2);
  conferir('entra com a senha nova', e3.tipo === 'ok');
  if (e3.tipo === 'ok') await auth.sair(e3.acesso);

  // recuperação: link verificado, uso único, tipo trocado recusado
  const rec = await link('recovery', email('conta'));
  conferir('link de recuperação como "convite" (tipo trocado) = invalido', (await auth.verificarLink(rec.th, 'troca_email')).tipo === 'invalido');
  const v1 = await auth.verificarLink(rec.th, 'recuperacao', ip);
  conferir('link de recuperação = ok e mesmo usuário (sessão do link encerrada)', v1.tipo === 'ok' && v1.userId === id, v1);
  conferir('o mesmo link de novo = invalido', (await auth.verificarLink(rec.th, 'recuperacao')).tipo === 'invalido');

  // convite novo (pendente) e pendente já confirmado (magiclink), pelo tipo "convite" do contrato
  const inv = await link('invite', email('pendente'));
  const v2 = await auth.verificarLink(inv.th, 'convite', ip);
  conferir('link de convite = ok (tipo invite)', v2.tipo === 'ok' && v2.userId === inv.id, v2);
  const mag = await link('magiclink', email('pendente'));
  const v3 = await auth.verificarLink(mag.th, 'convite', ip);
  conferir('link de conclusão (magiclink) pelo tipo "convite" = ok (2ª tentativa)', v3.tipo === 'ok' && v3.userId === inv.id, v3);
  conferir('link inventado = invalido', (await auth.verificarLink('a'.repeat(56), 'convite')).tipo === 'invalido');

  // exclusão: duas vezes
  conferir('apagar = true', await auth.apagarUsuario(id));
  conferir('apagar de novo (404) = true', await auth.apagarUsuario(id));
  conferir('usuario depois de apagar = null', (await auth.usuario(id)) === null);
} finally {
  for (const u of criados) await admin('DELETE', `/admin/users/${u}`).catch(() => null);
  const sobra = await admin('GET', '/admin/users?per_page=200');
  const lista = ((sobra.j.users as { email?: string }[] | undefined) ?? []).filter((u) => u.email?.startsWith(`l2b2-${rodada}`));
  conferir('nenhuma conta de teste sobrou', lista.length === 0, lista.length);
  fs.mkdirSync(path.join('D:\\Temp\\balcao-provas', 'l2b2'), { recursive: true });
  fs.writeFileSync(path.join('D:\\Temp\\balcao-provas', 'l2b2', `resultado-${rodada}.json`), JSON.stringify(res, null, 1));
  console.log(falhas === 0 ? 'L2B2 REAL: tudo certo' : `L2B2 REAL: ${falhas} falha(s)`);
  process.exitCode = falhas === 0 ? 0 : 1;
}
