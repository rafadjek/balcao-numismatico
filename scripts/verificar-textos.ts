import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Achado, listarArquivos, lerTexto, raizDosArgumentos, relatar } from './lib/varredura.ts';

// Termos proibidos por A10 no que o usuário vê (dist e src do web e do BFF) e restos do MVP.
const PROIBIDOS: ReadonlyArray<{ nome: string; re: RegExp }> = [
  { nome: 'curtidas', re: /curtid[ao]s?/i },
  { nome: 'visualizacoes', re: /visualiza[cç](ão|ões|ao|oes)/i },
  { nome: 'parcelamento', re: /parcelamento|parcelad[oa]s?|\bem\s+\d+\s*x\b/i },
  { nome: 'potencial-de-lucro', re: /potencial\s+de\s+lucro/i },
  { nome: 'raridade', re: /raridade/i },
  { nome: 'selo-verificado', re: /verificad[oa]s?(?![\p{L}\d])/iu },
  { nome: 'selo-ouro-prata-bronze', re: /\bselo\s+(de\s+)?(ouro|prata|bronze)\b|\b(ouro|prata|bronze)\s+verificad/i },
  { nome: 'autentico', re: /aut[êe]ntic[oa]s?(?![\p{L}\d])/iu },
  { nome: 'anuncios-seed', re: /ANUNCIOS_SEED/ },
  { nome: 'wa-me', re: /wa\.me/i },
  { nome: 'telefone-ficticio', re: /\(\d{2}\)\s?9?\d{4}[-\s]?\d{4}|\b\d{5}-\d{4}\b|\b55\d{2}9\d{8}\b|\b11\s?9{4,5}[-\s]?\d{4}\b/ },
];

/**
 * Exceções explícitas: o texto legal que NEGA a garantia e, por decisão do CTO (02/12/2026), o link
 * externo montado SÓ DEPOIS da revelação de contato (A05/A06 proíbem wa.me antes da revelação, não depois).
 * Cada item libera um termo (nome da regra) só quando a linha contém o trecho exato.
 */
export const EXCECOES_TEXTO_LEGAL: ReadonlyArray<{ regra: string; trecho: string }> = [
  { regra: 'autentico', trecho: 'não garante a autenticidade' },
  { regra: 'autentico', trecho: 'não atesta que a peça seja autêntica' },
  { regra: 'selo-verificado', trecho: 'não verificamos a peça' },
  { regra: 'wa-me', trecho: 'link_externo: `https://wa.me/${tel.replace(' },
  // M3/M4 (06/12/2026): nomes internos de RPC, o link para o chip do próprio Balcão (vincular a conta) e comentários.
  { regra: 'selo-verificado', trecho: "'facebook_verificado'" },
  { regra: 'wa-me', trecho: 'https://wa.me/${numero}?text=${encodeURIComponent(`VINCULAR ${codigo}`)}' },
  { regra: 'telefone-ficticio', trecho: 'é o chip do Balcão, nunca o de uma pessoa' },
  { regra: 'parcelamento', trecho: '/* Preço: grande e dourado, como no modelo. Sem parcelamento. */' },
];

const ALVOS = /^apps\/(web|bff)\/(dist|src)\//;
const TEXTO_UTIL = /\.(ts|tsx|mts|js|mjs|cjs|html|css|json|txt|md)$/i;

export function varrerTextos(raiz: string): Achado[] {
  const achados: Achado[] = [];
  for (const arquivo of listarArquivos(raiz)) {
    if (!ALVOS.test(arquivo) || !TEXTO_UTIL.test(arquivo)) continue;
    const texto = lerTexto(raiz, arquivo);
    if (texto === null) continue;
    texto.split(/\r?\n/).forEach((linha, i) => {
      for (const p of PROIBIDOS) {
        if (!p.re.test(linha)) continue;
        if (EXCECOES_TEXTO_LEGAL.some((e) => e.regra === p.nome && linha.includes(e.trecho))) continue;
        achados.push({ arquivo, linha: i + 1, regra: p.nome });
      }
    });
  }
  return achados;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { raiz } = raizDosArgumentos(process.argv.slice(2), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  process.exit(relatar('verificar:textos', varrerTextos(raiz)));
}
