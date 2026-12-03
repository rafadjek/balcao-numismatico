/**
 * Prova R1, etapa local (Node): roda o mesmo r1-processar.ts sobre o corpus e confere cada resultado com esperado.json.
 * Mede tempo de CPU do processo e memória (RSS e memória do WASM). Não aprova a R1: o que vale é a Edge Function.
 * Uso: node infra/provas/r1-local.ts <pasta-do-corpus> <pasta-com-node_modules-do-magick> [repeticoes]
 */
import fs from 'node:fs';
import path from 'node:path';

const [corpus, raizMagick, rep = '1'] = process.argv.slice(2) as [string, string, string?];
// O mesmo módulo ESM que r1-processar.ts importa (rodar a partir da pasta que tem o magick-wasm instalado).
const magick = await import('@imagemagick/magick-wasm');
const wasm = fs.readFileSync(path.join(raizMagick, 'node_modules/@imagemagick/magick-wasm/dist/x86/magick.wasm'));
await magick.initializeImageMagick(wasm);
const { processar } = (await import('./r1-processar.ts')) as typeof import('./r1-processar.ts');

const esperado = JSON.parse(fs.readFileSync(path.join(corpus, 'esperado.json'), 'utf8')) as Record<string, string>;
const saida = path.join(corpus, '..', 'saida-local');
fs.mkdirSync(saida, { recursive: true });
let falhas = 0;
const linhas: unknown[] = [];
for (let r = 0; r < Number(rep); r++) {
  for (const [nome, esp] of Object.entries(esperado)) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(corpus, nome)));
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const res = await processar(bytes);
    const cpu = process.cpuUsage(cpu0);
    const ms = Math.round(performance.now() - t0);
    const cpuMs = Math.round((cpu.user + cpu.system) / 1000);
    const rssMb = Math.round(process.memoryUsage().rss / 1048576);
    let obtido: string;
    if (res.ok) {
      obtido = esp.startsWith('ok:') ? `ok:${res.largura > res.altura ? '1200x800' : `${res.largura}x${res.altura}`}` : 'ok';
      if (esp.startsWith('ok:')) {
        const [l, a] = esp.slice(3).split('x').map(Number) as [number, number];
        obtido = res.origem.largura * res.origem.altura === l * a && res.largura === l && res.altura === a ? esp : `ok:${res.largura}x${res.altura}`;
      }
      fs.writeFileSync(path.join(saida, `${nome}.1600.webp`), res.grande);
      fs.writeFileSync(path.join(saida, `${nome}.480.webp`), res.pequena);
    } else obtido = res.recusa;
    const certo = obtido === esp;
    if (!certo) falhas++;
    const l = {
      nome, esperado: esp, obtido, certo, ms, cpuMs, rssMb,
      ...(res.ok ? { kb1600: Math.round(res.grande.length / 1024), kb480: Math.round(res.pequena.length / 1024), acimaDaMeta: res.acimaDaMeta, tempos: res.tempos, dhash: res.dhash.slice(0, 16) } : { detalhe: res.detalhe })
    };
    linhas.push(l);
    console.log(JSON.stringify(l));
  }
}
fs.writeFileSync(path.join(saida, 'resultado.json'), JSON.stringify(linhas, null, 1));
console.log(falhas === 0 ? 'LOCAL: todos os resultados certos' : `LOCAL: ${falhas} resultado(s) errado(s)`);
process.exitCode = falhas === 0 ? 0 : 1;
