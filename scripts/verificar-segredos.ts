import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Achado, listarArquivos, lerTexto, raizDosArgumentos, relatar } from './lib/varredura.ts';

// Mesmos formatos do Test-Segredo do auto-sync. O valor nunca é impresso.
const FORMATOS: ReadonlyArray<{ nome: string; re: RegExp }> = [
  { nome: 'chave-privada', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { nome: 'aws-akia', re: /AKIA[0-9A-Z]{16}/ },
  { nome: 'github-ghp', re: /ghp_[A-Za-z0-9]{36}/ },
  { nome: 'github-pat', re: /github_pat_[A-Za-z0-9_]{20,}/ },
  { nome: 'chave-sk', re: /sk-[A-Za-z0-9_-]{20,}/ },
];
const GENERICO = { nome: 'atribuicao-segredo', re: /(api[_-]?key|secret|token|senha|password|passwd)\s*[:=]\s*['"][^'"]{8,}['"]/i };
// Em testes só valem os formatos reais de chave (valores fictícios dão falso positivo).
const ARQUIVO_DE_TESTE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[A-Za-z0-9]+$|(^|\/)test_[^/]+\.py$/;
const ARQUIVO_PROIBIDO = /(^|\/)\.env(\..*)?$|\.(pem|key|crt|pfx|p12)$/i;
const ARQUIVO_PERMITIDO = /(^|\/)\.env\.example$/;

export function varrerSegredos(raiz: string): Achado[] {
  const achados: Achado[] = [];
  for (const arquivo of listarArquivos(raiz)) {
    if (ARQUIVO_PROIBIDO.test(arquivo) && !ARQUIVO_PERMITIDO.test(arquivo)) {
      achados.push({ arquivo, linha: 0, regra: 'arquivo-de-segredo-ou-certificado' });
    }
    const texto = lerTexto(raiz, arquivo);
    if (texto === null) continue;
    const regras = ARQUIVO_DE_TESTE.test(arquivo) ? FORMATOS : [...FORMATOS, GENERICO];
    texto.split(/\r?\n/).forEach((linha, i) => {
      for (const r of regras) if (r.re.test(linha)) achados.push({ arquivo, linha: i + 1, regra: r.nome });
    });
  }
  return achados;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { raiz } = raizDosArgumentos(process.argv.slice(2), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  process.exit(relatar('verificar:segredos', varrerSegredos(raiz)));
}
