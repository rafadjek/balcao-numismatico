/**
 * Vídeo "Como anunciar no Balcão" (passo a passo, celular). Grava a tela REAL do site contra o servidor completo local
 * (banco efêmero, nada vai para a produção) com legendas por cima, e salva em <saida>/como-anunciar.webm.
 *
 *   node infra/video/gravar-anunciar.ts <pasta-de-saida> <foto-frente.jpg> <foto-verso.jpg>
 *
 * Depois, converter para MP4 (WhatsApp e Facebook aceitam): infra/video/converter.py, passando o corte-inicio.txt.
 */
import { chromium, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [saida, frente, verso] = process.argv.slice(2);
if (!saida || !frente || !verso) {
  console.error('uso: node infra/video/gravar-anunciar.ts <pasta-de-saida> <frente.jpg> <verso.jpg>');
  process.exit(2);
}
const RAIZ = resolve(import.meta.dirname, '..', '..');
const FRASE_DE_TESTE = 'uma frase longa e boa'; // conta descartável do banco efêmero
const LARG = 412;
const ALT = 892;
mkdirSync(saida, { recursive: true });

const srv = spawn(process.execPath, ['scripts/pg-efemero.ts', 'tela'], { cwd: RAIZ, stdio: ['pipe', 'pipe', 'inherit'] });
const end = await new Promise<{ web: string; controle: string }>((ok, falha) => {
  const t = setTimeout(() => falha(new Error('servidor completo não subiu')), 200_000);
  srv.stdout?.on('data', (b: Buffer) => {
    const m = /\{"web":"[^"]+","controle":"[^"]+"\}/.exec(b.toString());
    if (m) { clearTimeout(t); ok(JSON.parse(m[0]) as { web: string; controle: string }); }
  });
  srv.on('exit', (c) => falha(new Error(`servidor saiu (${c})`)));
});
const controle = async (acao: string, dados: Record<string, string> = {}): Promise<Record<string, string>> =>
  (await (await fetch(`${end.controle}/__teste/${acao}`, { method: 'POST', body: JSON.stringify(dados) })).json()) as Record<string, string>;
await controle('canais', { modo: 'ausentes' });

const navegador = await chromium.launch({ channel: 'msedge', headless: true });
try {
  // 1. Conta pronta (fora do vídeo)
  const email = `video-${Date.now().toString(36)}@exemplo.invalid`;
  const prep = await navegador.newContext({ viewport: { width: LARG, height: ALT }, locale: 'pt-BR', ignoreHTTPSErrors: true, extraHTTPHeaders: { 'x-ip-teste': '198.51.110.1' } });
  const p0 = await prep.newPage();
  await p0.goto(`${end.web}/cadastro`);
  await p0.getByLabel('E-mail').fill(email);
  await p0.getByLabel('Nome de exibição').fill('Rafael');
  await p0.getByLabel('Estado (UF)').selectOption('SP');
  await p0.getByLabel(/Li e aceito/).check();
  await p0.getByLabel(/18 anos/).check();
  await p0.getByRole('button', { name: 'Criar conta', exact: true }).click();
  await p0.getByRole('heading', { name: 'Veja o seu e-mail' }).waitFor();
  const { link } = await controle('caixa', { email });
  await p0.goto(link as string);
  await p0.getByRole('button', { name: 'Confirmar e continuar', exact: true }).click();
  await p0.getByLabel('Senha nova', { exact: true }).fill(FRASE_DE_TESTE);
  await p0.getByLabel(/Li e aceito/).check();
  await p0.getByLabel(/18 anos/).check();
  await p0.getByRole('button', { name: 'Criar minha conta', exact: true }).click();
  await p0.waitForURL(/\/conta$/);
  // contato para compradores (sem ele a etapa Publicar mostra um aviso)
  await p0.getByRole('button', { name: 'Cadastrar contato', exact: true }).click();
  await p0.getByRole('radio', { name: 'E-mail' }).check();
  await p0.getByLabel('E-mail de contato').fill('vendas@exemplo.invalid');
  await p0.getByText(/Autorizo mostrar este contato/).click();
  await p0.getByRole('button', { name: 'Salvar contato', exact: true }).click();
  await p0.getByRole('dialog').getByLabel('Senha', { exact: true }).fill(FRASE_DE_TESTE);
  await p0.getByRole('dialog').getByRole('button', { name: 'Salvar contato' }).click();
  await p0.getByText(/Contato salvo/).waitFor();
  const estado = await prep.storageState();
  await prep.close();

  // 2. Gravação
  const ctx = await navegador.newContext({
    viewport: { width: LARG, height: ALT }, deviceScaleFactor: 1, locale: 'pt-BR', colorScheme: 'dark', ignoreHTTPSErrors: true,
    extraHTTPHeaders: { 'x-ip-teste': '198.51.110.1' }, storageState: estado,
    // só a gravação: a CSP do site bloqueia o estilo das legendas injetadas
    bypassCSP: true, recordVideo: { dir: saida, size: { width: LARG, height: ALT } }
  });
  const t0 = Date.now();
  const p = await ctx.newPage();
  const espera = (ms: number) => p.waitForTimeout(ms);
  // Legenda fixa no rodapé (acima do menu do celular) e cartão de abertura/fechamento. Só nesta gravação.
  const legenda = async (texto: string, ms = 2200) => {
    await p.evaluate((t) => {
      let el = document.getElementById('__legenda');
      if (!el) {
        el = document.createElement('div');
        el.id = '__legenda';
        el.setAttribute('style', 'position:fixed;left:12px;right:12px;top:12px;z-index:99999;padding:14px 16px;border-radius:14px;background:rgba(10,10,10,.92);border:2px solid #d9a93f;color:#fff;font:600 19px/1.35 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.5);pointer-events:none');
        document.body.appendChild(el);
      }
      el.textContent = t;
    }, texto);
    await espera(ms);
  };
  const cartao = async (titulo: string, sub: string, ms = 3200, fonte = 32) => {
    await p.evaluate(([t, s, f]) => {
      document.getElementById('__legenda')?.remove();
      const el = document.createElement('div');
      el.id = '__cartao';
      el.setAttribute('style', 'position:fixed;inset:0;z-index:100000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:32px;background:#0b0b0b;color:#f4e3b5;text-align:center;font-family:Georgia,serif');
      const img = document.createElement('img');
      img.src = '/marca/emblema-256.webp';
      img.setAttribute('style', 'width:120px;height:120px');
      const h = document.createElement('div');
      h.textContent = t as string;
      h.setAttribute('style', `font-size:${f}px;font-weight:700;line-height:1.2${f < 30 ? ";white-space:nowrap" : ""}`);
      const q = document.createElement('div');
      q.textContent = s as string;
      q.setAttribute('style', 'font:500 19px/1.4 system-ui,sans-serif;color:#e8d9b0');
      el.append(img, h, q);
      document.body.appendChild(el);
    }, [titulo, sub, fonte] as const);
    await espera(ms);
    await p.evaluate(() => document.getElementById('__cartao')?.remove());
  };
  const digitar = async (alvo: ReturnType<Page['getByLabel']>, texto: string) => {
    await alvo.click();
    await alvo.pressSequentially(texto, { delay: 55 });
    await espera(350);
  };

  await p.goto(`${end.web}/`);
  await p.getByRole('heading', { level: 1 }).first().waitFor();
  const corte = Math.max(0, (Date.now() - t0) / 1000 - 0.2); // o que vem antes do cartão (tela carregando) sai no MP4
  await cartao('Como anunciar no Balcão', 'Do celular, em 3 etapas. Grátis e sem comissão.');
  await legenda('1. Toque em Anunciar, no menu de baixo.');
  await p.getByRole('navigation', { name: 'Principal no celular' }).getByRole('link', { name: 'Anunciar' }).click();
  await p.getByText('Etapa 1 de 3: Fotos').waitFor();
  await espera(800);

  await legenda('2. Toque em Adicionar fotos. Mínimo 2: a foto 1 é a capa.');
  const [seletor] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('button', { name: 'Adicionar fotos' }).click()]);
  await seletor.setFiles([
    { name: 'frente.jpg', mimeType: 'image/jpeg', buffer: readFileSync(frente) },
    { name: 'verso.jpg', mimeType: 'image/jpeg', buffer: readFileSync(verso) }
  ]);
  await p.locator('.foto-n[data-estado="ok"]').nth(1).waitFor({ timeout: 30_000 });
  await espera(1200);

  await legenda('3. Preencha os dados da peça.', 1600);
  await p.getByRole('heading', { name: 'Dados da peça', exact: true }).scrollIntoViewIfNeeded();
  await p.getByLabel('Tipo', { exact: true }).selectOption({ label: 'Moeda' });
  await espera(600);
  await digitar(p.getByLabel('Título', { exact: true }), '1000 réis 1927 Brasil');
  await digitar(p.getByLabel('País', { exact: true }), 'Brasil');
  await digitar(p.getByLabel('Denominação', { exact: true }), '1000 Réis');
  await legenda('Para mudar uma linha, toque no lápis.', 1600);
  await p.getByRole('button', { name: 'Editar ano' }).click();
  await p.getByLabel('Ano', { exact: true }).pressSequentially('1927', { delay: 90 });
  await p.getByLabel('Ano', { exact: true }).press('Enter');
  await espera(500);
  await p.getByRole('button', { name: 'Editar material' }).click();
  await p.getByLabel('Material', { exact: true }).pressSequentially('Bronze-alumínio', { delay: 55 });
  await p.getByLabel('Material', { exact: true }).press('Enter');
  await espera(900);

  await legenda('4. Toque em Continuar.', 1500);
  await p.getByRole('button', { name: 'Continuar' }).click();
  await p.getByText('Etapa 2 de 3: Descrição e preço').waitFor();
  await legenda('5. Conte como está a peça e coloque o preço.', 1600);
  await digitar(p.getByRole('textbox', { name: 'Descrição' }), 'Moeda circulada, com desgaste natural e pátina escura. Sem limpeza.');
  await digitar(p.getByLabel(/^Preço/), '35,00');
  await espera(600);
  await p.getByRole('button', { name: 'Continuar' }).click();
  await p.getByText('Etapa 3 de 3: Publicar').waitFor();

  await legenda('6. Confira a prévia do anúncio.', 2600);
  await p.getByRole('checkbox', { name: /Conferi os dados e declaro/ }).scrollIntoViewIfNeeded();
  await legenda('Marque a declaração de que a peça pode ser vendida.', 1400);
  await p.getByRole('checkbox', { name: /Conferi os dados e declaro/ }).check();
  await espera(700);
  await legenda('7. Toque em Publicar anúncio.', 1400);
  await p.getByRole('button', { name: 'Publicar anúncio' }).click();
  await p.getByRole('heading', { name: 'Anúncio publicado' }).waitFor();
  await legenda('Pronto! A peça já está na vitrine.', 2400);

  await p.getByRole('link', { name: 'Ver meus anúncios' }).click();
  await p.getByRole('heading', { level: 1, name: 'Meus anúncios' }).waitFor();
  await legenda('Em Meus anúncios você pausa, edita ou marca como vendida.', 3000);
  await cartao('balcao-numismatico.pages.dev', 'Anuncie e encontre moedas, cédulas e selos entre colecionadores.', 3500, 20);

  const video = p.video();
  await ctx.close();
  const caminho = await video?.path();
  if (caminho) renameSync(caminho, join(saida, 'como-anunciar.webm'));
  for (const f of readdirSync(saida)) if (f.endsWith('.webm') && f !== 'como-anunciar.webm') console.log('sobrou', f);
  writeFileSync(join(saida, 'corte-inicio.txt'), corte.toFixed(2));
  console.log(JSON.stringify({ ok: true, video: join(saida, 'como-anunciar.webm'), corte_s: Number(corte.toFixed(2)) }));
} finally {
  await navegador.close();
  srv.stdin?.end();
  await new Promise((ok) => { srv.on('exit', ok); setTimeout(ok, 60_000); });
}
