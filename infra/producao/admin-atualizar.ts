/**
 * Senha do admin trocada pelo site: confere a senha nova no site e grava em D:/Backups/balcao/producao/admin.json (a fumaça usa).
 * A senha vem da variável ADMIN_NOVA (nunca pela linha de comando). O admin.json anterior vira admin.json.antes-<data>.
 * Uso pelo atalho cofre-balcao/atualizar-admin.cmd, que depois junta o admin.json ao cofre (cofre.ts incluir).
 *   node infra/producao/admin-atualizar.ts
 */
import fs from 'node:fs';

const ARQ = 'D:/Backups/balcao/producao/admin.json';
const ORIGEM = 'https://balcao-numismatico.pages.dev';
const senha = process.env.ADMIN_NOVA ?? '';
if (senha.length < 8) { console.error('Senha vazia ou curta (mínimo 8).'); process.exit(2); }
const atual = JSON.parse(fs.readFileSync(ARQ, 'utf8')) as { email: string; senha: string; conta_id?: string };

const r = await fetch(`${ORIGEM}/api/auth/login`, {
  method: 'POST', redirect: 'manual', headers: { origin: ORIGEM, 'content-type': 'application/json' }, body: JSON.stringify({ email: atual.email, senha })
});
if (r.status !== 200) { console.error(`O site recusou essa senha (HTTP ${r.status}). Nada foi gravado.`); process.exit(1); }
const j = (await r.json()) as { csrf?: string };
const cookie = /__Host-[^=]+=[^;]+/.exec(r.headers.get('set-cookie') ?? '')?.[0];
// Encerra a sessão aberta só para conferir.
if (cookie && j.csrf) await fetch(`${ORIGEM}/api/auth/logout`, { method: 'POST', redirect: 'manual', headers: { origin: ORIGEM, cookie, 'x-csrf': j.csrf } }).catch(() => undefined);

if (atual.senha !== senha) {
  fs.copyFileSync(ARQ, `${ARQ}.antes-${new Date().toISOString().slice(0, 10)}`);
  fs.writeFileSync(ARQ, JSON.stringify({ ...atual, senha }, null, 2));
}
console.log('Senha conferida no site e gravada em admin.json.');
