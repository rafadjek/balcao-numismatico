/**
 * Vídeos educativos para quem tem 50+ (07/12/2026): "Como vender no Balcão" e "Como comprar no Balcão".
 * Grava a tela REAL do site (celular, 412 px) contra o servidor completo local (banco efêmero, nada vai para a produção).
 * A conversa do WhatsApp aparece numa tela de conversa desenhada aqui, mas as respostas são as do robô de verdade:
 * cada mensagem vai ao servidor como a VM mandaria (ação 'robo' do servidor de teste, TELA_ROBO=1).
 * Antes de cada toque, uma seta pisca no lugar certo e a legenda diz o passo, com pausas longas.
 *
 *   node infra/video/gravar-tutoriais.ts <pasta-de-saida> <pasta-com-as-fotos>
 *
 * A pasta das fotos precisa ter 960-frente.jpg, 960-verso.jpg, 2000-frente.jpg, 2000-verso.jpg, 1000-frente.jpg e 1000-verso.jpg.
 * Saída: vendedor.webm, comprador.webm e corte-*.txt (segundos a cortar do começo). Converter: infra/video/converter.py.
 */
import { chromium, type Browser, type BrowserContextOptions, type Locator, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';

const [saida, pastaFotos] = process.argv.slice(2);
if (!saida || !pastaFotos) {
  console.error('uso: node infra/video/gravar-tutoriais.ts <pasta-de-saida> <pasta-com-as-fotos>');
  process.exit(2);
}
const RAIZ = resolve(import.meta.dirname, '..', '..');
const SENHA = `video ${randomUUID()}`; // contas descartáveis do banco efêmero, senha nova a cada gravação
const LARG = 412;
const ALT = 892;
const NUM_VENDEDOR = '5511988887777';
const NUM_COMPRADOR = '5521977776666';
const foto = (n: string) => readFileSync(join(pastaFotos, `${n}.jpg`));
mkdirSync(saida, { recursive: true });

const srv = spawn(process.execPath, ['scripts/pg-efemero.ts', 'tela'], { cwd: RAIZ, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, TELA_ROBO: '1' } });
const end = await new Promise<{ web: string; controle: string }>((ok, falha) => {
  const t = setTimeout(() => falha(new Error('servidor completo não subiu')), 240_000);
  srv.stdout?.on('data', (b: Buffer) => {
    const m = /\{"web":"[^"]+","controle":"[^"]+"\}/.exec(b.toString());
    if (m) { clearTimeout(t); ok(JSON.parse(m[0]) as { web: string; controle: string }); }
  });
  srv.on('exit', (c) => falha(new Error(`servidor saiu (${c})`)));
});
const controle = async <T = Record<string, unknown>>(acao: string, dados: Record<string, string> = {}): Promise<T> => {
  const r = await fetch(`${end.controle}/__teste/${acao}`, { method: 'POST', body: JSON.stringify(dados) });
  const j = (await r.json()) as T & { erro?: string };
  if (!r.ok) throw new Error(`${acao}: ${j.erro}`);
  return j;
};
interface Resposta { texto: string; opcoes?: string[] }
const robo = async (de: string, dados: Record<string, string>): Promise<Resposta[]> => (await controle<{ respostas: Resposta[] }>('robo', { de, ...dados })).respostas;
const log: string[] = [];
const registrar = (quem: string, r: Resposta[]) => r.forEach((x) => log.push(`[${quem}] ${x.texto}${x.opcoes ? `  {${x.opcoes.join(' | ')}}` : ''}`));

await controle('canais', { modo: 'ausentes' });
await controle('whatsapp');

/** Ferramentas de gravação de uma página: legenda, cartão, seta piscando, digitação lenta e a conversa do WhatsApp. */
function ferramentas(p: Page) {
  const espera = (ms: number) => p.waitForTimeout(ms);
  const estilo = async () => {
    await p.evaluate(() => {
      if (document.getElementById('__estilo-video')) return;
      const s = document.createElement('style');
      s.id = '__estilo-video';
      s.textContent = `
        @keyframes __pisca { 0%, 100% { opacity: 1; transform: translateY(0) } 50% { opacity: .25; transform: translateY(-10px) } }
        @keyframes __anel { 0% { box-shadow: 0 0 0 0 rgba(240,205,115,.9) } 100% { box-shadow: 0 0 0 18px rgba(240,205,115,0) } }
        #__legenda { position: fixed; left: 10px; right: 10px; top: 10px; z-index: 99999; padding: 14px 16px; border-radius: 14px;
          background: rgba(8,8,8,.94); border: 2px solid #d9a93f; color: #fff; font: 700 21px/1.35 system-ui, sans-serif;
          box-shadow: 0 8px 24px rgba(0,0,0,.55); pointer-events: none }
        #__legenda small { display: block; margin-top: 4px; font: 500 16px/1.35 system-ui, sans-serif; color: #f0dca8 }
        .__anel { position: fixed; z-index: 99998; border: 4px solid #f0cd73; border-radius: 12px; pointer-events: none; animation: __anel .9s ease-out infinite }
        .__seta { position: fixed; z-index: 99998; width: 54px; height: 54px; pointer-events: none; animation: __pisca .6s ease-in-out infinite }`;
      document.head.appendChild(s);
    });
  };
  const legenda = async (texto: string, ms = 3000, sub = '') => {
    await estilo();
    await p.evaluate(([t, s]) => {
      let el = document.getElementById('__legenda');
      if (!el) { el = document.createElement('div'); el.id = '__legenda'; document.body.appendChild(el); }
      el.textContent = t as string;
      if (s) { const q = document.createElement('small'); q.textContent = s as string; el.appendChild(q); }
    }, [texto, sub] as const);
    await espera(ms);
  };
  const semLegenda = () => p.evaluate(() => document.getElementById('__legenda')?.remove());
  const cartao = async (titulo: string, sub: string, ms = 4000, fonte = 30) => {
    await p.evaluate(([t, s, f]) => {
      document.getElementById('__legenda')?.remove();
      const el = document.createElement('div');
      el.id = '__cartao';
      el.setAttribute('style', 'position:fixed;inset:0;z-index:100000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:32px;background:#0b0b0b;color:#f4e3b5;text-align:center;font-family:Georgia,serif');
      const img = document.createElement('img');
      img.src = `${location.origin.startsWith('http') ? location.origin : ''}/marca/emblema-256.webp`;
      img.setAttribute('style', 'width:120px;height:120px');
      img.onerror = () => img.remove();
      const h = document.createElement('div');
      h.textContent = t as string;
      h.setAttribute('style', `font-size:${f}px;font-weight:700;line-height:1.2`);
      const q = document.createElement('div');
      q.textContent = s as string;
      q.setAttribute('style', 'font:500 20px/1.45 system-ui,sans-serif;color:#e8d9b0;white-space:pre-line');
      el.append(img, h, q);
      document.body.appendChild(el);
    }, [titulo, sub, fonte] as const);
    await espera(ms);
    await p.evaluate(() => document.getElementById('__cartao')?.remove());
  };
  /** Seta piscando apontando o próximo toque, com anel em volta. */
  const apontar = async (alvo: Locator, ms = 2000) => {
    await estilo();
    await alvo.scrollIntoViewIfNeeded();
    await espera(250);
    const b = await alvo.boundingBox();
    if (!b) return;
    await p.evaluate(({ x, y, w, h, alt }) => {
      const anel = document.createElement('div');
      anel.className = '__anel';
      anel.setAttribute('style', `left:${x - 6}px;top:${y - 6}px;width:${w + 12}px;height:${h + 12}px`);
      const seta = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      seta.setAttribute('class', '__seta');
      seta.setAttribute('viewBox', '0 0 24 24');
      const acima = y > 170;
      const cx = Math.min(Math.max(x + w / 2 - 27, 4), innerWidth - 58);
      seta.setAttribute('style', `left:${cx}px;top:${acima ? y - 64 : y + h + 10}px;${acima ? '' : 'rotate:180deg'}`);
      seta.innerHTML = '<path d="M12 22 3 11h6V2h6v9h6z" fill="#f0cd73" stroke="#1a1408" stroke-width="1.2"/>';
      anel.dataset.video = '1';
      seta.dataset.video = '1';
      document.body.append(anel, seta);
      void alt;
    }, { x: b.x, y: b.y, w: b.width, h: b.height, alt: ALT });
    await espera(ms);
    await p.evaluate(() => document.querySelectorAll('[data-video="1"]').forEach((e) => e.remove()));
  };
  const tocar = async (alvo: Locator, ms = 2000) => {
    await apontar(alvo, ms);
    await alvo.click();
  };
  const digitar = async (alvo: Locator, texto: string, atraso = 70) => {
    await apontar(alvo, 1300);
    await alvo.click();
    await alvo.pressSequentially(texto, { delay: atraso });
    await espera(500);
  };

  // ------------------------------------------------------------------ conversa do WhatsApp (desenhada; respostas reais)
  const conversa = async (contato: string) => {
    await p.setContent(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>
      * { box-sizing: border-box } body { margin: 0; font: 400 19px/1.4 system-ui, sans-serif; background: #0e0d0a; color: #f3ecdf; height: 100vh; overflow: hidden }
      .topo { position: fixed; left: 0; right: 0; top: 0; height: 168px; padding: 112px 16px 0; background: #1a1712; border-bottom: 1px solid #3a3122; display: flex; align-items: center; gap: 12px }
      .av { width: 44px; height: 44px; border-radius: 50%; background: #d9aa45; color: #15110a; display: grid; place-items: center; font: 700 22px Georgia, serif }
      .nome { font-weight: 700 } .sub { font-size: 14px; color: #c2b79f }
      #msgs { position: fixed; left: 0; right: 0; top: 168px; bottom: 76px; overflow-y: auto; padding: 14px 12px 24px; display: flex; flex-direction: column; gap: 10px; scroll-behavior: smooth }
      .b { max-width: 84%; padding: 10px 13px; border-radius: 14px; white-space: pre-wrap; overflow-wrap: anywhere; box-shadow: 0 1px 2px rgba(0,0,0,.4) }
      .r { align-self: flex-start; background: #221d15; border-top-left-radius: 4px } .e { align-self: flex-end; background: #2f4a2a; border-top-right-radius: 4px }
      .b a, .b u { color: #f0cd73 } .hora { display: block; text-align: right; font-size: 12px; color: #a99f88; margin-top: 2px }
      .fotos { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px } .fotos img { width: 100%; border-radius: 10px; display: block }
      .enq { align-self: flex-start; width: 84%; background: #221d15; border-radius: 14px; padding: 12px; border: 1px solid #3a3122 }
      .enq h4 { margin: 0 0 8px; font-size: 16px; color: #c2b79f; font-weight: 600 }
      .op { display: flex; align-items: center; gap: 12px; padding: 11px 6px; border-top: 1px solid #3a3122; font-weight: 600 }
      .op i { width: 24px; height: 24px; border: 2px solid #c2b79f; border-radius: 50%; flex: none } .op.x i { background: #5cd08f; border-color: #5cd08f }
      .dig { align-self: flex-start; color: #c2b79f; font-style: italic; font-size: 16px }
      .base { position: fixed; left: 0; right: 0; bottom: 0; height: 76px; padding: 12px; display: flex; gap: 10px; background: #1a1712; border-top: 1px solid #3a3122 }
      #campo { flex: 1; border-radius: 26px; border: 1px solid #3a3122; background: #0e0d0a; color: #f3ecdf; font: 19px system-ui; padding: 0 18px }
      #enviar { width: 52px; height: 52px; border-radius: 50%; border: 0; background: #d9aa45; color: #15110a; font-size: 24px }
      #anexo { width: 52px; height: 52px; border-radius: 50%; border: 1px solid #3a3122; background: #0e0d0a; color: #f0cd73; font-size: 24px }
    </style></head><body>
      <div class="topo"><div class="av">B</div><div><div class="nome"></div><div class="sub">WhatsApp · robô do Balcão</div></div></div>
      <div id="msgs"></div>
      <div class="base"><button id="anexo" aria-label="Anexar fotos">+</button><input id="campo" aria-label="Mensagem" placeholder="Mensagem"><button id="enviar" aria-label="Enviar">➤</button></div>
    </body></html>`);
    await p.evaluate((c) => { document.querySelector('.nome')!.textContent = c; }, contato);
  };
  const hora = () => new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
  const balao = (lado: 'r' | 'e', texto: string) =>
    p.evaluate(([l, t, h]) => {
      const el = document.createElement('div');
      el.className = `b ${l}`;
      // *negrito* do WhatsApp; links sublinhados
      const esc = (t as string).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
      el.innerHTML = esc.replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/(https?:\/\/\S+)/g, '<u>$1</u>') + `<span class="hora">${h}</span>`;
      const m = document.getElementById('msgs')!;
      m.appendChild(el);
      m.scrollTop = m.scrollHeight;
    }, [lado, texto, hora()] as const);
  /** O que o robô respondeu: "digitando…", o texto e a enquete (quando houver). */
  const respostas = async (r: Resposta[], leitura = 1) => {
    for (const x of r) {
      await p.evaluate(() => { const d = document.createElement('div'); d.className = 'dig'; d.id = '__dig'; d.textContent = 'digitando…'; const m = document.getElementById('msgs')!; m.appendChild(d); m.scrollTop = m.scrollHeight; });
      await espera(900);
      await p.evaluate(() => document.getElementById('__dig')?.remove());
      // no vídeo o link mostra o endereço do site no ar, não o do servidor de teste
      await balao('r', x.texto.replace(/https?:\/\/127\.0\.0\.1:\d+/g, 'https://balcao-numismatico.pages.dev'));
      if (x.opcoes) {
        await p.evaluate((ops) => {
          const e = document.createElement('div');
          e.className = 'enq';
          e.innerHTML = '<h4>Toque numa opção</h4>';
          for (const o of ops) { const d = document.createElement('div'); d.className = 'op'; d.dataset.op = o; d.innerHTML = '<i></i><span></span>'; d.querySelector('span')!.textContent = o; e.appendChild(d); }
          const m = document.getElementById('msgs')!;
          m.appendChild(e);
          m.scrollTop = m.scrollHeight;
        }, x.opcoes);
      }
      // tempo de leitura: ~1 s a cada 60 letras, entre 2,5 e 9 s
      await espera(Math.min(9000, Math.max(2500, (x.texto.length / 60) * 1000 * leitura)));
    }
  };
  const escrever = async (texto: string) => {
    const campo = p.locator('#campo');
    await apontar(campo, 1200);
    await campo.pressSequentially(texto, { delay: 85 });
    await espera(400);
    await apontar(p.locator('#enviar'), 1300);
    await p.evaluate(() => { (document.getElementById('campo') as HTMLInputElement).value = ''; });
    await balao('e', texto);
    await espera(400);
  };
  const escolher = async (opcao: string) => {
    const linha = p.locator('.enq').last().locator(`.op[data-op="${opcao}"]`);
    await apontar(linha, 1800);
    await linha.evaluate((e) => e.classList.add('x'));
    await espera(700);
  };
  const fotos = async (nomes: string[]) => {
    await apontar(p.locator('#anexo'), 1600);
    await p.evaluate((srcs) => {
      const el = document.createElement('div');
      el.className = 'b e fotos';
      for (const s of srcs) { const i = document.createElement('img'); i.src = s; el.appendChild(i); }
      const m = document.getElementById('msgs')!;
      m.appendChild(el);
      setTimeout(() => (m.scrollTop = m.scrollHeight), 50);
    }, nomes.map((n) => `data:image/jpeg;base64,${foto(n).toString('base64')}`));
    await espera(1200);
  };
  return { espera, legenda, semLegenda, cartao, apontar, tocar, digitar, conversa, respostas, escrever, escolher, fotos };
}
type F = ReturnType<typeof ferramentas>;

/** Uma volta completa no robô: manda e mostra as respostas. */
async function diz(f: F, de: string, quem: string, texto: string, opcao = false): Promise<Resposta[]> {
  if (opcao) await f.escolher(texto);
  else await f.escrever(texto);
  const r = await robo(de, { texto });
  registrar(quem, r);
  await f.respostas(r);
  return r;
}
async function mandaFotos(f: F, de: string, quem: string, nomes: string[]): Promise<Resposta[]> {
  await f.fotos(nomes);
  for (const n of nomes) registrar(quem, await robo(de, { foto_b64: foto(n).toString('base64') }));
  const r = await robo(de, { texto: '', midia: 'fotos_fim' });
  registrar(quem, r);
  await f.respostas(r);
  return r;
}
const tem = (r: Resposta[], s: string | RegExp) => r.some((x) => (typeof s === 'string' ? x.texto.includes(s) : s.test(x.texto)));
const opcoes = (r: Resposta[]) => r.filter((x) => x.opcoes).pop()?.opcoes ?? [];

/** Cadastro pela tela, com seta e legenda em cada passo (os dois vídeos). */
async function cadastro(p: Page, f: F, nome: string, uf: string, curto: boolean): Promise<string> {
  const email = `${nome.toLowerCase().replace(/\W/g, '')}-${Date.now().toString(36)}@exemplo.invalid`;
  await f.legenda('Primeiro, crie a sua conta. É grátis.', curto ? 2200 : 3000, 'Toque em Entrar, no alto da tela.');
  await f.tocar(p.getByRole('link', { name: 'Entrar' }).first());
  await p.getByRole('link', { name: 'Criar conta' }).first().waitFor();
  await f.legenda('Toque em Criar conta.', 2200);
  await f.tocar(p.getByRole('link', { name: 'Criar conta' }).first());
  await p.getByLabel('E-mail').waitFor();
  await f.legenda('Escreva o seu e-mail e o nome que vai aparecer no site.', 2600);
  await f.digitar(p.getByLabel('E-mail'), email, 35);
  await f.digitar(p.getByLabel('Nome de exibição'), nome);
  await f.legenda('Escolha o seu estado.', 2000);
  await f.apontar(p.getByLabel('Estado (UF)'), 1400);
  await p.getByLabel('Estado (UF)').selectOption(uf);
  await f.legenda('Marque as duas caixinhas: os termos e a idade.', 2600);
  await f.tocar(p.getByLabel(/Li e aceito/), 1300);
  await f.tocar(p.getByLabel(/18 anos/), 1300);
  await f.legenda('Toque em Criar conta.', 1800);
  await f.tocar(p.getByRole('button', { name: 'Criar conta', exact: true }));
  await p.getByRole('heading', { name: 'Veja o seu e-mail' }).waitFor();
  await f.legenda('Agora abra o seu e-mail.', 3200, 'Chega uma mensagem do Balcão. Toque no link dela.');
  const { link } = await controle<{ link: string }>('caixa', { email });
  await p.goto(link);
  await p.getByRole('button', { name: 'Confirmar e continuar', exact: true }).waitFor();
  await f.legenda('O link abre esta página. Toque em Confirmar e continuar.', 2600);
  await f.tocar(p.getByRole('button', { name: 'Confirmar e continuar', exact: true }));
  await p.getByLabel('Senha nova', { exact: true }).waitFor();
  await f.legenda('Crie uma senha com 8 letras ou mais.', 2600, 'Dica: uma frase fácil de lembrar.');
  await f.digitar(p.getByLabel('Senha nova', { exact: true }), SENHA, 45);
  await f.tocar(p.getByLabel(/Li e aceito/), 1100);
  await f.tocar(p.getByLabel(/18 anos/), 1100);
  await f.legenda('Toque em Criar minha conta.', 1800);
  await f.tocar(p.getByRole('button', { name: 'Criar minha conta', exact: true }));
  await p.waitForURL(/\/conta$/);
  await f.legenda('Pronto! A sua conta está criada.', 2800);
  return email;
}

/** Liga o WhatsApp do número `de` à conta da página (cartão da Conta → código → VINCULAR na conversa). */
async function ligarWhatsapp(p: Page, f: F, de: string, quem: string): Promise<void> {
  const card = p.locator('#whatsapp');
  await card.scrollIntoViewIfNeeded();
  await f.legenda('Agora ligue o seu WhatsApp ao Balcão.', 3000, 'Na sua conta, no quadro WhatsApp.');
  await f.tocar(card.getByRole('button', { name: 'Ligar meu WhatsApp' }));
  const numero = card.locator('.whats-codigo__numero');
  await numero.waitFor();
  const codigo = (await numero.textContent())!.trim();
  await f.legenda('Aparece um código. Toque em Abrir o WhatsApp.', 3000, 'A mensagem com o código já vem escrita: é só enviar.');
  await f.apontar(card.locator('a.botao--verde'), 2400);
  await f.conversa('Balcão Numismático');
  await f.legenda('No WhatsApp, toque em enviar.', 2000);
  const r = await diz(f, de, quem, `VINCULAR ${codigo}`);
  if (!tem(r, 'ligado')) throw new Error(`vincular falhou: ${JSON.stringify(r)}`);
  await f.legenda('Pronto: o WhatsApp está ligado à sua conta.', 2600);
}

/** Anúncio pelo robô sem gravar (dados para o vídeo do comprador). */
async function anunciarSemVideo(de: string, titulo: string, preco: string, fotosN: string[]): Promise<void> {
  const passos: Array<() => Promise<Resposta[]>> = [
    () => robo(de, { texto: 'Anunciar uma peça' }),
    ...fotosN.map((n) => () => robo(de, { foto_b64: foto(n).toString('base64') })),
    () => robo(de, { texto: '', midia: 'fotos_fim' }),
    () => robo(de, { texto: 'Continuar' }),
    () => robo(de, { texto: titulo }),
    () => robo(de, { texto: preco }),
    () => robo(de, { texto: 'Pular' }),
    () => robo(de, { texto: 'Publicar' })
  ];
  for (const passo of passos) registrar('semente', await passo());
}

async function gravar(nav: Browser, nome: string, estado: BrowserContextOptions['storageState'], roteiro: (p: Page, f: F) => Promise<void>) {
  const ctx = await nav.newContext({
    viewport: { width: LARG, height: ALT }, deviceScaleFactor: 1, locale: 'pt-BR', colorScheme: 'dark', ignoreHTTPSErrors: true,
    extraHTTPHeaders: { 'x-ip-teste': nome === 'vendedor' ? '198.51.110.21' : '198.51.110.22' }, ...(estado ? { storageState: estado } : {}),
    // só a gravação: a CSP do site bloquearia o estilo das legendas e da conversa desenhada
    bypassCSP: true, recordVideo: { dir: saida, size: { width: LARG, height: ALT } }
  });
  const t0 = Date.now();
  const p = await ctx.newPage();
  const f = ferramentas(p);
  await p.goto(`${end.web}/`);
  await p.getByRole('heading', { level: 1 }).first().waitFor();
  await p.evaluate(() => document.fonts.ready);
  const corte = Math.max(0, (Date.now() - t0) / 1000 - 0.2);
  try {
    await roteiro(p, f);
  } catch (e) {
    await p.screenshot({ path: join(saida, `erro-${nome}.png`) });
    throw e;
  }
  const video = p.video();
  await ctx.close();
  const caminho = await video?.path();
  if (caminho) renameSync(caminho, join(saida, `${nome}.webm`));
  writeFileSync(join(saida, `corte-${nome}.txt`), corte.toFixed(2));
}

const navegador = await chromium.launch({ channel: 'msedge', headless: true });
let codigoVendedor = '';
try {
  // ======================================================================== VENDEDOR
  await gravar(navegador, 'vendedor', undefined, async (p, f) => {
    await f.cartao('Como vender no Balcão', 'Do celular, pelo WhatsApp.\nGrátis e sem comissão.', 4200);
    await cadastro(p, f, 'Antônio Silva', 'SP', false);
    await ligarWhatsapp(p, f, NUM_VENDEDOR, 'vendedor');
    await f.legenda('Para anunciar, escolha Anunciar uma peça.', 2600, 'Se as opções sumirem, escreva menu.');
    await diz(f, NUM_VENDEDOR, 'vendedor', 'Anunciar uma peça', true);
    await f.legenda('Tire as fotos da moeda e mande todas de uma vez.', 3200, 'Toque no + e escolha as fotos. Mínimo 2.');
    await mandaFotos(f, NUM_VENDEDOR, 'vendedor', ['960-frente', '960-verso']);
    await f.legenda('O robô confere as fotos. Toque em Continuar.', 2400);
    let r = await diz(f, NUM_VENDEDOR, 'vendedor', 'Continuar', true);
    if (tem(r, /título/i)) {
      await f.legenda('Escreva o nome da peça: valor, ano e país.', 2600);
      await diz(f, NUM_VENDEDOR, 'vendedor', 'Moeda 960 Réis 1868 Império, prata');
    }
    await f.legenda('Escreva o preço. Só os números.', 2400);
    r = await diz(f, NUM_VENDEDOR, 'vendedor', '180,00');
    if (opcoes(r).includes('Pular')) {
      await f.legenda('A descrição é opcional. Aqui vamos pular.', 2400);
      await diz(f, NUM_VENDEDOR, 'vendedor', 'Pular', true);
    }
    await f.legenda('Confira tudo e toque em Publicar.', 2600);
    r = await diz(f, NUM_VENDEDOR, 'vendedor', 'Publicar', true);
    const link = /https?:\/\/\S+\/anuncio\/(NUM-\d+)/.exec(r.map((x) => x.texto).join('\n'));
    if (!link) throw new Error(`sem link do anúncio: ${JSON.stringify(r)}`);
    codigoVendedor = link[1]!;
    await f.legenda('Pronto! O anúncio já está no site.', 3200, 'O robô manda o link. Toque nele para ver.');

    // Tour no site
    await p.goto(`${end.web}/anuncio/${codigoVendedor}`);
    await p.getByRole('heading', { level: 1 }).waitFor();
    await f.legenda('Este é o seu anúncio no site.', 3000, 'Quem procura a peça vê as fotos, o preço e o seu estado.');
    await f.legenda('As setas trocam a foto.', 2000);
    await f.tocar(p.getByRole('button', { name: /^Próxima foto/ }));
    await f.espera(1500);
    await f.legenda('Na Mesa de inspeção o comprador vê de perto, com lupa.', 3000);
    await f.tocar(p.getByRole('link', { name: 'Mesa de inspeção' }));
    await p.getByRole('heading', { level: 1, name: 'Mesa de inspeção' }).waitFor();
    const palco = p.locator('.mesa__palco').first();
    await palco.scrollIntoViewIfNeeded();
    const b = (await palco.boundingBox())!;
    await f.semLegenda();
    for (let i = 0; i <= 24; i++) {
      await p.mouse.move(b.x + b.width * (0.3 + i * 0.016), b.y + b.height * (0.42 + Math.sin(i / 4) * 0.08), { steps: 2 });
      await f.espera(90);
    }
    await f.espera(800);
    await p.mouse.move(2, 2);
    await f.legenda('Em Meus anúncios você pausa, edita ou marca como vendida.', 3000);
    await p.goto(`${end.web}/meus-anuncios`);
    await p.getByRole('heading', { level: 1, name: 'Meus anúncios' }).waitFor();
    await f.espera(2600);

    // Facebook
    await p.goto(`${end.web}/conta#facebook`);
    const fb = p.locator('#facebook');
    await fb.waitFor();
    await fb.scrollIntoViewIfNeeded();
    await f.legenda('Quer mostrar a peça no Facebook também?', 3000, 'Toque em Autorizar a divulgação.');
    const autorizar = fb.getByRole('button', { name: 'Autorizar a divulgação' });
    if (await autorizar.count()) {
      await f.tocar(autorizar);
      await f.espera(1500);
    }
    await f.cartao('No Facebook', 'Seus anúncios aparecem na página\nBalcão Numismático, com as fotos e o link.\n\nQuem comentar "quero" recebe o link.\nAos domingos sai a vitrine da semana.', 6500, 28);
    await f.cartao('balcao-numismatico.pages.dev', 'Anuncie pelo WhatsApp em poucos minutos.\nGrátis e sem comissão.', 4200, 22);
  });

  // ======================================================================== dados para o comprador (fora do vídeo)
  await anunciarSemVideo(NUM_VENDEDOR, 'Moeda 2000 Réis 1935 Santos Dumont, prata', '150,00', ['2000-frente', '2000-verso']);
  await anunciarSemVideo(NUM_VENDEDOR, 'Moeda 1000 Réis 1927 Independência', '45,00', ['1000-frente', '1000-verso']);

  // ======================================================================== COMPRADOR
  await gravar(navegador, 'comprador', undefined, async (p, f) => {
    await f.cartao('Como comprar no Balcão', 'Encontre moedas, cédulas e selos\nde outros colecionadores.', 4200);
    await cadastro(p, f, 'Maria Souza', 'RJ', true);

    // Busca pelo WhatsApp (o número não precisa estar ligado para buscar)
    await f.cartao('Buscar pelo WhatsApp', 'Salve o número do Balcão no celular\ne mande um "oi".', 4000, 28);
    await f.conversa('Balcão Numismático');
    const r = await diz(f, NUM_COMPRADOR, 'comprador', 'oi');
    const busca = opcoes(r).find((o) => /Buscar/i.test(o));
    await f.legenda('Toque em Buscar peças.', 2200);
    await diz(f, NUM_COMPRADOR, 'comprador', busca ?? '1', Boolean(busca));
    await f.legenda('Escreva o que procura: valor e ano.', 2600);
    await diz(f, NUM_COMPRADOR, 'comprador', '960 réis');
    await f.legenda('O robô mostra as peças à venda, com o link de cada uma.', 3400);

    // Alerta no site
    await p.goto(`${end.web}/alertas`);
    await p.getByRole('heading', { level: 1, name: 'Radar' }).waitFor();
    await f.legenda('Não achou? Crie um alerta.', 3000, 'O Balcão avisa quando a peça aparecer.');
    await f.digitar(p.getByRole('textbox', { name: 'O que você procura?' }), '2000 réis 1935');
    await f.legenda('Toque em Criar alerta.', 2000);
    await f.tocar(p.getByRole('button', { name: 'Criar alerta' }));
    await f.espera(2200);

    // Tour no site
    await p.goto(`${end.web}/`);
    await p.getByRole('heading', { level: 1 }).first().waitFor();
    await f.legenda('No site, procure pelo nome da peça.', 2600);
    await f.digitar(p.getByRole('searchbox', { name: 'Buscar peças' }), '960');
    await p.keyboard.press('Enter');
    await p.locator('.cartela').first().waitFor();
    await f.espera(1200);
    await f.legenda('Toque na peça para ver tudo.', 2200);
    await f.tocar(p.locator('.cartela').first().locator('.cartela__titulo a'));
    await p.getByRole('heading', { level: 1 }).waitFor();
    await f.legenda('Veja as fotos: as setas trocam de lado.', 2600);
    await f.tocar(p.getByRole('button', { name: /^Próxima foto/ }));
    await f.espera(1200);
    await f.legenda('Gostou? O coração guarda nos favoritos.', 2600);
    await f.tocar(p.getByRole('button', { name: /^Guardar nos favoritos/ }));
    await f.espera(1200);
    await f.legenda('Para combinar a compra, toque em Ver contato.', 3000, 'Vocês combinam direto. O Balcão não recebe pagamento.');
    const ver = p.getByRole('button', { name: 'Ver contato' });
    if (await ver.count()) await f.apontar(ver, 2600);
    await f.legenda('No Garimpo aparecem indícios de variantes e preços baixos.', 3400, 'São indícios: confira sempre com o vendedor.');
    await p.goto(`${end.web}/garimpo`);
    await p.getByRole('heading', { level: 1, name: 'Garimpo' }).waitFor();
    await f.espera(2600);
    await f.legenda('Em Meu álbum, anote as peças que faltam na coleção.', 3200, 'Quando alguém anunciar, aparece o selo "Falta na sua coleção".');
    await p.goto(`${end.web}/album`);
    await p.getByRole('heading', { level: 1, name: 'Meu álbum' }).waitFor();
    await f.digitar(p.getByRole('textbox', { name: 'Peça que falta' }), '2000 réis 1935');
    await f.tocar(p.getByRole('button', { name: 'Incluir no álbum' }), 1600);
    await p.getByText('2000 réis 1935', { exact: true }).first().waitFor();
    await f.espera(1500);
    await p.locator('.cartela__falta').first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    if (await p.locator('.cartela__falta').count()) {
      await f.apontar(p.locator('.cartela__falta').first(), 2600);
      await f.legenda('Olha: essa peça está à venda agora!', 2800);
    }
    await f.cartao('No Facebook', 'Siga a página Balcão Numismático.\nComente "quero" num post\ne receba o link da peça.', 5500, 28);
    await f.cartao('balcao-numismatico.pages.dev', 'Compre direto de outros colecionadores.\nGrátis e sem comissão.', 4200, 22);
  });
  writeFileSync(join(saida, 'conversas.txt'), log.join('\n\n'));
  console.log(JSON.stringify({ ok: true, anuncio: codigoVendedor }));
} catch (e) {
  writeFileSync(join(saida, 'conversas.txt'), log.join('\n\n'));
  throw e;
} finally {
  await navegador.close();
  srv.stdin?.end();
  await new Promise((ok) => { srv.on('exit', ok); setTimeout(ok, 60_000); });
}
