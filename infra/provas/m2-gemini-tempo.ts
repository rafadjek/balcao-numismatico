/**
 * Prova do M2 (A63): manda a foto ao Gemini real com a instrução e o esquema definitivos do anúncio, 5 vezes, e mede tempo e validade.
 * Uso: node infra/provas/m2-gemini-tempo.ts <foto.jpg> [modelo]   (chave em D:/Backups/balcao/producao/gemini.txt; nada impresso dela)
 * Resultado de 05/12/2026 (gemini-flash-lite-latest, cédula de 1 Real): 5/5 válidas, 1,5 a 1,8 s. Com o título pedido ao modelo,
 * 3 de 5 estouravam a resposta (o modelo despejava tudo no título; até 117 s sem limite de tokens).
 */
import fs from 'node:fs';
import { ESQUEMA_GEMINI_ANUNCIO, INSTRUCAO_IA_ANUNCIO, filtrarSugestaoIa } from '@balcao/shared/dominio';

const chave = fs.readFileSync('D:/Backups/balcao/producao/gemini.txt', 'utf8').trim();
const img = fs.readFileSync(process.argv[2] ?? '').toString('base64');
const modelo = process.argv[3] ?? 'gemini-flash-lite-latest';
for (let i = 0; i < 5; i++) {
  const corpo = {
    contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'image/jpeg', data: img } }, { text: INSTRUCAO_IA_ANUNCIO }] }],
    generationConfig: {
      responseMimeType: 'application/json', responseJsonSchema: ESQUEMA_GEMINI_ANUNCIO, temperature: 0, maxOutputTokens: 800,
      ...(modelo.includes('lite') ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {})
    }
  };
  const t0 = Date.now();
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': chave }, body: JSON.stringify(corpo)
  });
  const j = (await r.json()) as { candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[]; error?: { message?: string } };
  const txt = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? j.error?.message ?? '';
  let s: unknown = null;
  try { s = filtrarSugestaoIa(JSON.parse(txt)); } catch { /* inválida */ }
  console.log(`#${i + 1} HTTP ${r.status} ${Date.now() - t0} ms ${j.candidates?.[0]?.finishReason ?? '-'} | ${s ? JSON.stringify(s) : `INVÁLIDA: ${txt.slice(0, 120)}`}`);
}
