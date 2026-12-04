/**
 * Fotos no navegador (plano seção 8): a redução poupa dados e CPU, mas o servidor não confia nela
 * e confere tudo de novo (tipo pelo conteúdo, tamanho, megapixels, metadados).
 * Este arquivo só tem lógica pura (testada no vitest); o desenho no canvas fica em reduzir.ts.
 */
import { formatarDataHora } from '@balcao/shared/formatos';

export const FOTO_MAX_BYTES = 8 * 1024 * 1024;
export const LADO_MAX = 1600;
export const MEGAPIXELS_MAX = 40;
/** Acima disto nem tentamos ler no aparelho: o celular pode travar. */
export const ORIGINAL_MAX_BYTES = 60 * 1024 * 1024;
export const FOTOS_MAX = 8;

export type TipoImagem = 'image/jpeg' | 'image/png' | 'image/webp';

const MARCAS_HEIF = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'];

/** Tipo pelo conteúdo (primeiros bytes), nunca pelo nome ou pelo tipo informado. */
export function detectarFormato(b: Uint8Array): TipoImagem | 'heif' | 'avif' | 'desconhecido' {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  const txt = (de: number, ate: number) => String.fromCharCode(...b.slice(de, ate));
  if (b.length >= 12 && txt(0, 4) === 'RIFF' && txt(8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 12 && txt(4, 8) === 'ftyp') {
    const marca = txt(8, 12).toLowerCase();
    if (marca === 'avif' || marca === 'avis') return 'avif';
    if (MARCAS_HEIF.includes(marca)) return 'heif';
  }
  return 'desconhecido';
}

export function formatarTamanho(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(mb >= 10 ? 0 : 1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const MSG_HEIC =
  'Esta foto está em HEIC (formato de alta eficiência do iPhone) e o Balcão não lê esse formato. Tire a foto de novo em JPEG (no iPhone: Ajustes, Câmera, Formatos, Mais compatível) ou escolha um JPEG ou PNG.';
export const MSG_WEBP_ILEGIVEL = 'O aparelho não conseguiu ler esta foto WebP para prepará-la. Escolha a foto em JPEG ou PNG.';
export const MSG_FORMATO = 'Este arquivo não é uma foto JPEG, PNG ou WebP. Tire a foto de novo ou escolha outro arquivo.';

export type ResultadoArquivo = { ok: true; tipo: TipoImagem } | { ok: false; mensagem: string };

/** Confere o arquivo antes de gastar tempo lendo a imagem. `cabecalho` são os primeiros 16 bytes. */
export function validarArquivo(arq: { nome: string; tamanho: number; cabecalho: Uint8Array }): ResultadoArquivo {
  if (arq.tamanho === 0) return { ok: false, mensagem: 'O arquivo está vazio. Tire a foto de novo ou escolha outro arquivo.' };
  const f = detectarFormato(arq.cabecalho);
  if (f === 'heif' || (f === 'desconhecido' && /\.(heic|heif)$/i.test(arq.nome))) return { ok: false, mensagem: MSG_HEIC };
  if (f === 'avif' || f === 'desconhecido') return { ok: false, mensagem: MSG_FORMATO };
  if (arq.tamanho > ORIGINAL_MAX_BYTES) {
    return { ok: false, mensagem: `O arquivo tem ${formatarTamanho(arq.tamanho)}, grande demais para o aparelho ler. Tire a foto de novo com resolução menor.` };
  }
  return { ok: true, tipo: f };
}

/** Novo tamanho: o lado maior vai a no máximo `max`; nunca amplia; mantém a proporção. */
export function dimensoesReduzidas(w: number, h: number, max = LADO_MAX): { largura: number; altura: number; reduzida: boolean } {
  const maior = Math.max(w, h);
  if (maior <= max) return { largura: w, altura: h, reduzida: false };
  const f = max / maior;
  return { largura: Math.max(1, Math.round(w * f)), altura: Math.max(1, Math.round(h * f)), reduzida: true };
}

export function excedeMegapixels(w: number, h: number): boolean {
  return w * h > MEGAPIXELS_MAX * 1_000_000;
}

/** Depois de reduzir: ainda passa do limite do servidor? Diz o problema e a saída. */
export function mensagemTamanho(bytes: number): string | null {
  if (bytes <= FOTO_MAX_BYTES) return null;
  return `O arquivo tem ${formatarTamanho(bytes)}. O limite é 8 MB. Tire a foto de novo ou reduza o tamanho.`;
}

/** Espera antes de repetir o envio: a 2ª tentativa encontra a função de fotos já aquecida (prova L3B2). */
export const REPETIR_ENVIO_MS = 2000;

type EnvioFoto = { ok: true } | { ok: false; erro: { tipo: string; codigo?: string } };

/**
 * Envia e, se o processador estiver indisponível (503), repete uma única vez depois de REPETIR_ENVIO_MS.
 * Repetir é seguro: no 503 o servidor apaga os arquivos e, se o apagamento der certo, libera a vaga
 * (apps/bff/src/rotas-anuncios.ts, POST /api/fotos). Se o apagamento falhar, a vaga fica presa até vencer e a
 * repetição recebe LIMITE_ATINGIDO: aí vale o 503 original ("fora do ar"), não "limite por hoje".
 * Nenhum outro erro é repetido.
 */
export async function enviarComRepeticao<R extends EnvioFoto>(enviar: () => Promise<R>, esperar: (ms: number) => Promise<void>): Promise<R> {
  const r = await enviar();
  if (r.ok || r.erro.tipo !== 'api' || r.erro.codigo !== 'PROCESSADOR_INDISPONIVEL') return r;
  await esperar(REPETIR_ENVIO_MS);
  const r2 = await enviar();
  return !r2.ok && r2.erro.tipo === 'api' && r2.erro.codigo === 'LIMITE_ATINGIDO' ? r : r2;
}

/**
 * Espera curta = vaga de envio simultâneo (`foto_reserva_s`, 60 s por padrão), não o limite de 24 h.
 * Presume a reserva padrão: com `foto_reserva_s` acima de 120 s, o simultâneo aparece como limite com horário
 * (correção definitiva: o banco dizer o motivo no 429).
 */
export const ESPERA_CURTA_MS = 120_000;

/**
 * Texto do erro de envio da foto, por código do contrato (a decisão vem do código, não da mensagem).
 * LIMITE_ATINGIDO cobre o limite de 24 h e o de envios simultâneos: a espera separa os dois. Ela vem do
 * `Retry-After` (relógio do servidor) e, sem ele, de `tentarEm` menos o relógio do aparelho.
 */
export function mensagemErroFoto(codigo: string | undefined, status: number, limite: { tentarEm?: string; retryAfterS?: number } = {}, agora: number = Date.now()): string {
  switch (codigo) {
    case 'CORPO_GRANDE':
      return 'O servidor recusou a foto por ser grande demais (limite de 8 MB). Tire a foto de novo ou reduza o tamanho.';
    case 'TIPO_NAO_SUPORTADO':
      return 'O servidor só aceita JPEG, PNG ou WebP. Tire a foto de novo ou escolha outro arquivo.';
    case 'IMAGEM_INVALIDA':
      return 'O servidor não conseguiu abrir esta imagem. Ela pode estar danificada ou ser grande demais (limite de 40 megapixels). Tire a foto de novo.';
    case 'COTA_ARMAZENAMENTO':
      return 'O espaço para fotos do Balcão está cheio por agora. Seus campos continuam aqui; tente de novo mais tarde.';
    case 'PROCESSADOR_INDISPONIVEL':
      return 'O serviço que prepara as fotos está fora do ar agora. Seus campos continuam aqui; tente de novo em alguns minutos.';
    case 'LIMITE_ATINGIDO': {
      const quando = limite.tentarEm ? new Date(limite.tentarEm).getTime() : Number.NaN;
      const espera = limite.retryAfterS !== undefined ? limite.retryAfterS * 1000 : quando - agora;
      if (Number.isNaN(quando)) return espera <= ESPERA_CURTA_MS ? 'Muitas fotos sendo preparadas agora. Tente de novo em 1 minuto.' : 'Limite de envio de fotos atingido. Tente de novo mais tarde.';
      if (espera <= ESPERA_CURTA_MS) return 'Muitas fotos sendo preparadas agora. Tente de novo em 1 minuto.';
      const [dia, hora] = formatarDataHora(quando).split(' ');
      return `Limite de fotos atingido. Volte a enviar a partir de ${dia?.slice(0, 5)} às ${hora}.`;
    }
    case 'CONTENT_LENGTH_OBRIGATORIO':
      return 'Não deu para enviar esta foto. Tire a foto de novo.';
    default:
      return status >= 500 ? 'Algo falhou do nosso lado ao enviar a foto. Tente de novo em instantes.' : 'Não deu para enviar esta foto. Tente de novo.';
  }
}
