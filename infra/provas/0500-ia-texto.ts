/**
 * Prova da 0500 (robô do WhatsApp): manda TODAS as fotos de um anúncio ao Gemini real com a instrução e o esquema do texto do anúncio
 * (INSTRUCAO_IA_ANUNCIO_TEXTO), como o BFF faz, e mede tempo, validade e o texto que sobra depois do filtro.
 * Uso: node infra/provas/0500-ia-texto.ts <pasta com .webp> "a1,a2" "b1,b2" ... [--modelo gemini-flash-lite-latest] [--vezes 2]
 * (cada grupo = um anúncio; nomes sem extensão). Chave em D:/Backups/balcao/producao/gemini.txt; nada impresso dela.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ESQUEMA_GEMINI_ANUNCIO_TEXTO, INSTRUCAO_IA_ANUNCIO_TEXTO, filtrarSugestaoIa } from '@balcao/shared/dominio';

const args = process.argv.slice(2);
const opc = (n: string, padrao: string): string => { const i = args.indexOf(n); return i >= 0 ? (args.splice(i, 2)[1] ?? padrao) : padrao; };
const modelo = opc('--modelo', 'gemini-flash-lite-latest');
const vezes = Number(opc('--vezes', '1'));
const [pasta, ...grupos] = args;
const chave = fs.readFileSync('D:/Backups/balcao/producao/gemini.txt', 'utf8').trim();

for (const g of grupos) {
  const imgs = g.split(',').map((n) => fs.readFileSync(path.join(pasta ?? '', `${n}.webp`)).toString('base64'));
  for (let i = 0; i < vezes; i++) {
    const corpo = {
      contents: [{ role: 'user', parts: [...imgs.flatMap((data, k) => [{ text: `Foto ${k + 1} de ${imgs.length}:` }, { inline_data: { mime_type: 'image/webp', data } }]), { text: INSTRUCAO_IA_ANUNCIO_TEXTO }] }],
      generationConfig: {
        responseMimeType: 'application/json', responseJsonSchema: ESQUEMA_GEMINI_ANUNCIO_TEXTO, temperature: 0, maxOutputTokens: 1600,
        ...(modelo.includes('lite') ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {})
      }
    };
    const t0 = Date.now();
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': chave }, body: JSON.stringify(corpo)
    });
    const j = (await r.json()) as { candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[]; error?: { message?: string } };
    const txt = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? j.error?.message ?? '';
    let s: ReturnType<typeof filtrarSugestaoIa> = null;
    try { s = filtrarSugestaoIa(JSON.parse(txt), { texto: true }); } catch { /* inválida */ }
    console.log(`\n=== [${g}] #${i + 1} HTTP ${r.status} ${Date.now() - t0} ms ${j.candidates?.[0]?.finishReason ?? '-'}`);
    if (!s) { console.log(`INVÁLIDA: ${txt.slice(0, 300)}`); continue; }
    console.log(s.texto ?? '(sem texto)');
    console.log(`-- tipo=${s.tipo} campos=${JSON.stringify(s.campos)} cons=${s.conservacao ?? '-'} pecas=${s.pecas.length}${s.variante ? ` variante="${s.variante.texto}"` : ''}`);
    try { const bruto = JSON.parse(txt) as { texto?: string; fotos?: string[] }; console.log(`-- fotos: ${JSON.stringify(bruto.fotos)}`); if (bruto.texto && bruto.texto !== s.texto) console.log(`-- (filtro tirou linhas) bruto: ${JSON.stringify(bruto.texto)}`); } catch { /* */ }
  }
}
