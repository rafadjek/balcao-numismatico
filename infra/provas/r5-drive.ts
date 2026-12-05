/**
 * Prova R5, parte Drive: o destino REAL do backup (`DestinoRclone` de infra/backup/destino.ts) no Google Drive da conta
 * dedicada, com app OAuth próprio e escopo `drive.file` (o rclone só enxerga o que ele mesmo criou).
 *
 *   node infra/provas/r5-drive.ts conectar   (lê D:\Temp\balcao-provas\r5\oauth-cliente.json e abre o navegador uma vez)
 *   node infra/provas/r5-drive.ts prova      (envia, confere o SHA-256 do Drive, lê de volta, apaga sem lixeira)
 *
 * Tudo sensível fica em D:\Temp\balcao-provas\r5 (fora do Git) e nunca é impresso: client secret, token, nomes de conta.
 * Só arquivos fictícios `r5-*` numa pasta `balcao-r5-prova`, apagada no fim mesmo se algo falhar.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DestinoRclone, enviarConferido } from '../backup/destino.ts';
import { sha256 } from '../backup/cifra.ts';

const DIR = 'D:\\Temp\\balcao-provas\\r5';
const RCLONE = process.env.RCLONE_BIN ?? 'D:\\Arquivos de Programas\\rclone\\rclone.exe';
const CONF = path.join(DIR, 'rclone.conf');
const PASTA = 'balcao-r5-prova';
fs.mkdirSync(DIR, { recursive: true });

const modo = process.argv[2] ?? '';

function rclone(args: string[]): { codigo: number; saida: string } {
  const r = spawnSync(RCLONE, ['--config', CONF, ...args], { encoding: 'utf8', windowsHide: true, timeout: 300_000 });
  return { codigo: r.status ?? -1, saida: r.stdout ?? '' };
}

if (modo === 'conectar') {
  const bruto = JSON.parse(fs.readFileSync(path.join(DIR, 'oauth-cliente.json'), 'utf8')) as { installed?: { client_id?: string; client_secret?: string } };
  const id = bruto.installed?.client_id ?? '';
  const segredo = bruto.installed?.client_secret ?? '';
  if (!/\.apps\.googleusercontent\.com$/.test(id) || segredo.length < 10) throw new Error('oauth-cliente.json precisa ser do tipo "App para computador" (chave "installed")');
  if (fs.existsSync(CONF)) throw new Error('rclone.conf já existe: apague-o para conectar de novo');
  // Abre o navegador; o Rafael entra com a conta dedicada e autoriza. Nada da saída é guardado no log.
  const p = spawn(RCLONE, ['--config', CONF, 'config', 'create', 'balcao', 'drive', `client_id=${id}`, `client_secret=${segredo}`, 'scope=drive.file',
    'config_is_local=true', 'config_change_team_drive=false', '--non-interactive'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  p.stdout.on('data', () => {});
  p.stderr.on('data', (d: Buffer) => { const m = /https?:\/\/127\.0\.0\.1:\d+\/auth\S*/.exec(d.toString()); if (m) console.log(`Se o navegador não abrir sozinho: ${m[0]}`); });
  const codigo: number = await new Promise((ok) => p.on('close', (c) => ok(c ?? -1)));
  const conf = fs.existsSync(CONF) ? fs.readFileSync(CONF, 'utf8') : '';
  const temToken = /"refresh_token":"[^"]+"/.test(conf);
  console.log(codigo === 0 && temToken ? 'OK   conectado (token guardado em r5\\rclone.conf)' : `FALHOU conectar (código ${codigo}, token ${temToken ? 'sim' : 'não'})`);
  process.exit(codigo === 0 && temToken ? 0 : 1);
}

if (modo !== 'prova') {
  console.log('uso: node infra/provas/r5-drive.ts conectar|prova');
  process.exit(2);
}

const res: Record<string, unknown> = { quando: new Date().toISOString(), rclone: rclone(['version']).saida.split('\n')[0] };
let falhas = 0;
const conferir = (nome: string, ok: boolean, obs: unknown = '') => {
  res[nome] = { ok, obs };
  if (!ok) falhas++;
  console.log(`${ok ? 'OK  ' : 'FALHOU'} ${nome} ${typeof obs === 'string' ? obs : JSON.stringify(obs)}`);
};

const destino = new DestinoRclone(`balcao:${PASTA}`, CONF, RCLONE);
const nomes: string[] = [];
try {
  const conf = fs.readFileSync(CONF, 'utf8');
  conferir('escopo do remoto = drive.file', /^scope = drive\.file$/m.test(conf));
  conferir('client_id próprio (não o compartilhado do rclone)', /^client_id = .+\.apps\.googleusercontent\.com$/m.test(conf) && !conf.includes('202264815644'));

  const sobre = rclone(['about', 'balcao:', '--json']);
  const q = sobre.codigo === 0 ? (JSON.parse(sobre.saida) as { total?: number; used?: number; free?: number; trashed?: number }) : {};
  const gb = (n?: number) => (typeof n === 'number' ? Math.round((n / 2 ** 30) * 100) / 100 : null);
  conferir('cota do Drive lida', sobre.codigo === 0 && typeof q.total === 'number', { totalGiB: gb(q.total), usadoGiB: gb(q.used), livreGiB: gb(q.free), lixeiraGiB: gb(q.trashed) });

  // drive.file: na raiz, o app só pode ver o que ele criou. Qualquer outra coisa da conta não aparece.
  const raiz = rclone(['lsf', 'balcao:', '--max-depth', '1']);
  const visiveis = raiz.saida.split('\n').filter((l) => l.trim() && l.trim() !== `${PASTA}/`);
  conferir('o app não enxerga arquivos que não criou (raiz vazia fora da pasta de prova)', raiz.codigo === 0 && visiveis.length === 0, { itensVisiveis: visiveis.length });

  // Três tamanhos: texto pequeno, 5 MiB e 40 MiB aleatórios (o dump cifrado do M1 é bem menor que isso).
  const amostras: [string, Uint8Array][] = [
    [`prova-${crypto.randomBytes(4).toString('hex')}.txt`, new TextEncoder().encode('prova R5 do Balcão: arquivo fictício\n')],
    [`prova-${crypto.randomBytes(4).toString('hex')}.bin`, new Uint8Array(crypto.randomBytes(5 * 2 ** 20))],
    [`prova-${crypto.randomBytes(4).toString('hex')}.age`, new Uint8Array(crypto.randomBytes(40 * 2 ** 20))]
  ];
  for (const [nome, dados] of amostras) {
    nomes.push(nome);
    const t0 = performance.now();
    let ok = false;
    try { ok = (await enviarConferido(destino, nome, dados)) === sha256(dados); } catch (e) { res[`erro-${nome}`] = (e as Error).message; }
    conferir(`enviar ${(dados.length / 2 ** 20).toFixed(2)} MiB e o SHA-256 do Drive confere`, ok, `${Math.round(performance.now() - t0)} ms`);
  }
  const lidos = await destino.ler(nomes[1] as string);
  conferir('ler de volta = mesmos bytes', !!lidos && sha256(lidos) === sha256(amostras[1]?.[1] as Uint8Array));
  const lista = await destino.listar();
  conferir('listar mostra os 3 arquivos com data', nomes.every((n) => lista.some((a) => a.nome === n && !Number.isNaN(a.modificado.getTime()))), { listados: lista.length });
  conferir('arquivo inexistente: hash = null', (await destino.hash('prova-naoexiste.txt')) === null);

  for (const n of nomes) await destino.apagar(n);
  conferir('apagar: some da pasta', (await destino.listar()).length === 0);
  const lixeira = rclone(['lsf', 'balcao:', '-R', '--drive-trashed-only']);
  const naLixeira = lixeira.saida.split('\n').filter((l) => nomes.some((n) => l.endsWith(n)));
  conferir('apagar sem lixeira: nada na lixeira do Drive', lixeira.codigo === 0 && naLixeira.length === 0, { naLixeira: naLixeira.length });

  const tok = /"expiry":"([^"]+)"/.exec(fs.readFileSync(CONF, 'utf8'));
  res.tokenDeAcessoVence = tok?.[1] ?? null; // só o de acesso (1 h); o de renovação não tem data: é o teste de 8 dias do L9
} catch (e) {
  conferir('erro inesperado', false, (e as Error).message);
} finally {
  for (const n of nomes) { try { await destino.apagar(n); } catch { /* conferido abaixo */ } }
  rclone(['--drive-use-trash=false', 'rmdir', `balcao:${PASTA}`]);
  const sobra = rclone(['lsf', 'balcao:', '--max-depth', '1']).saida.trim();
  conferir('limpeza: pasta de prova removida', sobra === '', sobra ? 'sobrou algo na raiz' : '');
}
res.falhas = falhas;
const arq = path.join(DIR, `drive-${Date.now()}.json`);
fs.writeFileSync(arq, JSON.stringify(res, null, 2));
console.log(`\n${falhas === 0 ? 'PROVA DO DRIVE OK' : `${falhas} FALHA(S)`}  (${arq})`);
process.exit(falhas === 0 ? 0 : 1);
