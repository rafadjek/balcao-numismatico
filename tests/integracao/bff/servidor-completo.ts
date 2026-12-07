/**
 * L8 (A48): o Balcão inteiro num endereço só, para o navegador percorrer o fluxo real.
 * Banco REAL local (base efêmera), Auth/Storage/processador simulados, BFF em HTTP real e a tela montada (apps/web/dist).
 * A tela vai em https com certificado próprio de uso único (o cookie da sessão é `__Host-`, que exige conexão segura).
 * O endereço da tela (`web`) serve os arquivos da tela e repassa /api, /midia e /anuncio ao BFF, como o Pages fará.
 * O endereço de controle (`controle`) só existe aqui: caixa de e-mail, papéis, canais e o tick. Nunca vai para produção.
 *
 * Uso: node tests/integracao/bff/servidor-completo.ts  → imprime {"web":"...","controle":"..."} e espera o stdin fechar.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assinarChamada } from '../../../apps/agendador/src/assinatura.ts';
import { criarProcessadorSimulado } from '../../../apps/bff/src/adaptadores-simulados.ts';
import { criarIaGemini } from '../../../apps/bff/src/ia-gemini.ts';
import * as iaSim from '../../simuladores/ia/servidor.ts';
import type { ArmazenamentoPort, ProcessadorPort } from '../../../apps/bff/src/portas.ts';
import { flags, montarAmbiente } from './ambiente.ts';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DIST = path.join(RAIZ, 'apps', 'web', 'dist');
if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('falta o build da tela: npm.cmd --workspace=apps/web run build');
  process.exit(2);
}
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const TIPOS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};

/** Certificado autoassinado para 127.0.0.1, gerado pelo openssl do Git (nunca guardado no repositório). */
function certificado(): { key: Buffer; cert: Buffer } {
  const pasta = fs.mkdtempSync(path.join(process.env.TEMP ?? 'D:/Temp', 'balcao-tls-'));
  const candidatos = ['openssl'];
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    candidatos.push(path.resolve(exec, '..', '..', 'bin', 'openssl.exe'), path.resolve(exec, '..', '..', '..', 'usr', 'bin', 'openssl.exe'));
  } catch { /* sem git: só o openssl do PATH */ }
  const kp = path.join(pasta, 'k.pem'); const cp = path.join(pasta, 'c.pem');
  for (const bin of candidatos) {
    try {
      execFileSync(bin, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
        '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', kp, '-out', cp], { stdio: 'ignore' });
      const r = { key: fs.readFileSync(kp), cert: fs.readFileSync(cp) };
      fs.rmSync(pasta, { recursive: true, force: true });
      return r;
    } catch { /* tenta o próximo */ }
  }
  fs.rmSync(pasta, { recursive: true, force: true });
  console.error('openssl não encontrado (vem com o Git para Windows)');
  process.exit(2);
}

const ouvir = (s: http.Server): Promise<number> => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as { port: number }).port)));

// O canal de e-mail fica de verdade no banco (o PoolBanco o apaga a cada cadastro quando canalReal é falso).
flags.canalReal = true;
const a = await montarAmbiente();
await a.config('email_teto_dia', 100000);

// Processador: o simulado confere a assinatura; a imagem guardada é a própria foto enviada (o navegador mostra JPEG/PNG).
const procReal: ProcessadorPort = {
  async processar(corpo, tamanho, fotoId, tipo) {
    // Só neste servidor de teste: lê o fluxo para guardar a própria foto (o BFF nunca lê o corpo).
    const bytes = new Uint8Array(await new Response(corpo).arrayBuffer());
    const guardaOriginal: ArmazenamentoPort = { ...a.storage.porta, gravar: (k) => a.storage.porta.gravar(k, bytes) };
    return criarProcessadorSimulado(a.processador.url, { armazenamento: guardaOriginal })
      .processar(new Response(bytes).body as ReadableStream<Uint8Array<ArrayBuffer>>, tamanho, fotoId, tipo);
  }
};

// IA por foto (M2): o adaptador REAL do Gemini apontado para o simulador local (nenhuma chave ou rede de verdade).
const simIa = await iaSim.iniciarSimulador();
const portaIa = criarIaGemini({ chave: 'chave-de-teste-gemini-0123456789', modelos: ['gemini-flash-latest', 'gemini-flash-lite-latest'], base: simIa.url });

let alvo = '';
const web = https.createServer(certificado(), (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (/^\/(api|midia|anuncio)(\/|$)/.test(url.pathname)) {
    const cab = { ...req.headers, host: new URL(alvo).host, 'x-ip-teste': (req.headers['x-ip-teste'] as string | undefined) ?? '203.0.113.50' };
    const p = http.request(`${alvo}${req.url}`, { method: req.method, headers: cab }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    p.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(p);
    return;
  }
  let caminho: string;
  try { caminho = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end(); return; }
  const arq = path.join(DIST, path.normalize(caminho).replace(/^([/\\])+/, ''));
  const dentro = arq.startsWith(DIST + path.sep) && fs.existsSync(arq) && fs.statSync(arq).isFile();
  const final = dentro ? arq : path.join(DIST, 'index.html');
  res.writeHead(200, {
    'content-type': TIPOS[path.extname(final)] ?? 'application/octet-stream', 'content-security-policy': CSP,
    'x-content-type-options': 'nosniff', 'cache-control': 'no-store'
  });
  fs.createReadStream(final).pipe(res);
});
const portaWeb = await ouvir(web as unknown as http.Server);
const origem = `https://127.0.0.1:${portaWeb}`;
// Robô do WhatsApp simulado (só para os vídeos: TELA_ROBO=1). A ação 'robo' faz o papel da VM: manda a mensagem assinada
// e devolve as respostas que sairiam para aquele número. Desligado, nada muda para os testes de tela.
const ROBO_HMAC = process.env.TELA_ROBO === '1' ? 'chave-de-teste-robo-video-0123456789abcdef012345' : undefined;
const ROBO_NUMERO = '5511910451063';
const bff = await a.criarBff({
  env: { SITE_ORIGIN: origem, ...(ROBO_HMAC ? { ROBO_HMAC, WHATSAPP_ROBO_NUMERO: ROBO_NUMERO } : {}) }, processador: procReal, buscaPorMinuto: 10_000, ia: portaIa,
  modeloHtml: async () => fs.promises.readFile(path.join(DIST, 'index.html'), 'utf8')
});
alvo = bff.url;

/* ------------------------------------------------------------------------------------------- controle */
const ticks: string[] = [];
async function tick(): Promise<number> {
  const corpo = JSON.stringify({ lote: 5 });
  const c = await assinarChamada({ chave: a.env.TICK_HMAC as string, metodo: 'POST', caminho: '/api/interno/tick', corpo, agora: Date.now() });
  const r = await fetch(`${bff.url}/api/interno/tick`, { method: 'POST', headers: { ...c, 'content-type': 'application/json', 'x-ip-teste': '203.0.113.99' }, body: corpo });
  ticks.push(`${r.status} ${(await r.text()).slice(0, 400)}`);
  return r.status;
}
const idPorNome = async (nome: string): Promise<string> => {
  const r = await a.q<{ id: string }>(`SELECT id FROM balcao.conta WHERE nome = $1`, [nome]);
  if (r.length !== 1) throw new Error(`conta "${nome}": ${r.length} encontradas`);
  return r[0]!.id;
};
const acoes: Record<string, (d: Record<string, string>) => Promise<unknown>> = {
  /** Último link mandado ao e-mail, já apontando para a tela. */
  async caixa(d) {
    const link = (await a.caixa()).filter((m) => m.para === d.email).pop()?.link ?? '';
    return { link: link.replace(/^http:\/\/127\.0\.0\.1/, origem) };
  },
  async papel(d) {
    await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [await idPorNome(d.nome!), d.papel]);
    return {};
  },
  /** ausentes: sem credencial (o estado de fábrica da migração 0160); fora_do_ar: ligados, com falhas e o circuito aberto. */
  async canais(d) {
    await a.adm.query(`INSERT INTO balcao.canal (nome) VALUES ('whatsapp'),('ia'),('facebook') ON CONFLICT DO NOTHING`);
    if (d.modo === 'ausentes') {
      await a.adm.query(`UPDATE balcao.canal SET ligado = false, estado = 'desligado', falhas = 0, aberto_ate = NULL, ultima_checagem = NULL,
        erro_codigo = 'AGUARDANDO_CREDENCIAL' WHERE nome IN ('whatsapp','ia','facebook')`);
    } else {
      await a.adm.query(`UPDATE balcao.canal SET ligado = true, estado = 'degradado', falhas = 9, aberto_ate = now() + interval '1 hour',
        ultima_checagem = now(), erro_codigo = 'FORA_DO_AR' WHERE nome IN ('whatsapp','ia','facebook')`);
    }
    return { canais: await a.q(`SELECT nome, ligado, estado FROM balcao.canal ORDER BY nome`) };
  },
  async tick() { return { status: await tick() }; },
  /** IA por foto: liga o canal 'ia' e escolhe o cenário do simulador (sucesso, json_invalido, timeout, 429, campos_proibidos, 404_primeiro). */
  async ia(d) {
    const cen = (d.cenario ?? 'sucesso') as iaSim.CenarioIa;
    if (!iaSim.CENARIOS_IA.includes(cen)) throw new Error('cenário desconhecido');
    simIa.cenario(cen);
    await a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado) VALUES ('ia', true, 'ok')
      ON CONFLICT (nome) DO UPDATE SET ligado = true, estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL`);
    return { cenario: cen, ...simIa.detalhe(), ultimo: undefined };
  },
  /** Exclusão pedida pela tela: passa a carência, o diário é conferido (L7) e o tick termina o serviço. */
  async excluir(d) {
    const id = await idPorNome(d.nome!);
    const liberar = () => a.adm.query(`UPDATE balcao.pedido_exclusao SET proxima_tentativa_em = now() - interval '1 second' WHERE conta_id = $1`, [id]);
    await a.adm.query(`UPDATE balcao.pedido_exclusao SET executar_em = now() - interval '1 second' WHERE conta_id = $1`, [id]);
    await tick();
    await a.adm.query(`UPDATE balcao.supressao SET exportado_em = now() WHERE referencia = $1 AND exportado_em IS NULL`, [id]);
    await liberar(); await tick();
    await liberar(); await tick();
    const p = (await a.q<{ estado: string }>(`SELECT estado FROM balcao.pedido_exclusao WHERE conta_id = $1`, [id]))[0];
    const c = (await a.q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [id]))[0];
    const res = { pedido: p?.estado ?? null, conta: c?.estado ?? null };
    if (res.pedido !== 'concluido') console.error(JSON.stringify({ ticks: ticks.slice(-3), pedido: await a.q(`SELECT * FROM balcao.pedido_exclusao WHERE conta_id = $1`, [id]) }));
    return res;
  },
  /** 0420: liga (1) ou desliga (0) a publicação automática; desligada, o anúncio enviado vai para a fila da moderação. */
  async publicacao(d) {
    await a.q(`UPDATE balcao.config SET valor = to_jsonb($1::int) WHERE chave = 'publicacao_automatica'`, [d.ligada === '0' ? 0 : 1]);
    return { ligada: d.ligada !== '0' };
  },
  /** Vídeos: WhatsApp ligado, chip confirmado e conectado. */
  async whatsapp() {
    await a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado, chip_confirmado_em) VALUES ('whatsapp', true, 'ok', now())
      ON CONFLICT (nome) DO UPDATE SET ligado = true, estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL, chip_confirmado_em = now()`);
    await a.adm.query(`UPDATE balcao.wa_conexao SET estado = 'conectado', qr = NULL, qr_expira_em = NULL`);
    return { ok: true };
  },
  /** Vídeos: o papel da VM. Manda texto (ou foto em base64) de `de` e devolve as respostas para `de` (texto e enquete). */
  async robo(d) {
    if (!ROBO_HMAC) throw new Error('robô desligado (TELA_ROBO=1)');
    const vm = async (caminho: string, corpo: unknown) => {
      const txt = JSON.stringify(corpo);
      const cab = await assinarChamada({ chave: ROBO_HMAC, metodo: 'POST', caminho, corpo: txt, agora: Date.now() });
      const r = await fetch(`${bff.url}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ip-teste': '203.0.113.98', ...cab }, body: txt });
      const t = await r.text();
      if (r.status >= 400) throw new Error(`${caminho} ${r.status} ${t.slice(0, 200)}`);
      return t ? (JSON.parse(t) as Record<string, unknown>) : {};
    };
    const mid = `v-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if (d.foto_b64) await vm('/api/interno/robo/foto', { mensagem_id: mid, de: d.de, tipo: 'image/jpeg', imagem_b64: d.foto_b64 });
    else await vm('/api/interno/robo/mensagem', { mensagem_id: mid, de: d.de, texto: d.texto ?? '', ...(d.midia ? { midia: d.midia } : {}) });
    const respostas: Array<{ texto: string; opcoes?: string[] }> = [];
    for (let i = 0; i < 20; i++) {
      await a.adm.query(`UPDATE balcao.wa_envio SET enviado_em = enviado_em - interval '1 hour' WHERE estado = 'enviado'`);
      const r = await vm('/api/interno/robo/reservar', { executor: 'vm-video' });
      const job = r.job as { id: number; para: string; texto: string; opcoes?: string[] } | null;
      if (!job) break;
      if (job.para === d.de) respostas.push({ texto: job.texto, ...(job.opcoes ? { opcoes: job.opcoes } : {}) });
      await vm('/api/interno/robo/resultado', { id: job.id, executor: 'vm-video', resultado: 'enviado' });
    }
    return { respostas };
  },
  async anuncio(d) {
    return (await a.q(`SELECT estado, titulo FROM balcao.anuncio WHERE titulo = $1`, [d.titulo]))[0] ?? null;
  }
};
const controle = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', (b: Buffer) => { corpo += b.toString(); });
  req.on('end', () => {
    const nome = (req.url ?? '').replace(/^\/__teste\//, '');
    const fn = acoes[nome];
    const responder = (st: number, j: unknown) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    // só o próprio teste (Node, sem Origin) chamando 127.0.0.1:porta; página de navegador ou outro host é recusada
    if (req.headers.host !== `127.0.0.1:${portaControle}` || req.headers.origin !== undefined) return responder(403, { erro: 'recusado' });
    if (!fn || req.method !== 'POST') return responder(404, { erro: 'ação desconhecida' });
    let dados: Record<string, string>;
    try { dados = corpo ? (JSON.parse(corpo) as Record<string, string>) : {}; } catch { return responder(400, { erro: 'corpo inválido' }); }
    fn(dados).then((j) => responder(200, j ?? {}), (e: Error) => responder(500, { erro: e.message }));
  });
});
let portaControle = 0;
portaControle = await ouvir(controle);

let saindo = false;
async function sair(): Promise<void> {
  if (saindo) return;
  saindo = true;
  web.closeAllConnections(); web.close(); controle.close();
  await simIa.encerrar().catch(() => undefined);
  await a.encerrar().catch((e: Error) => console.error(e.message));
  process.exit(0);
}
process.stdin.on('end', () => void sair());
process.stdin.on('close', () => void sair());
process.stdin.resume();
for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(s, () => void sair());
setTimeout(() => void sair(), Number(process.env.VIDA_MAX_S ?? 1800) * 1000).unref();
console.log(JSON.stringify({ web: origem, controle: `http://127.0.0.1:${portaControle}` }));
