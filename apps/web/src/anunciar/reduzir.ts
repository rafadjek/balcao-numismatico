import { LADO_MAX, MSG_WEBP_ILEGIVEL, dimensoesReduzidas, excedeMegapixels, mensagemTamanho, validarArquivo, type TipoImagem } from './fotos';

export type FotoPronta = { ok: true; blob: Blob; largura: number; altura: number; reduzida: boolean } | { ok: false; mensagem: string };

/**
 * Lê o arquivo, confere o tipo pelo conteúdo e, se for preciso, reduz para no máximo 1600 px (JPEG).
 * WebP sempre sai convertido em JPEG: o servidor só aceita JPEG e PNG (prova R1, 03/12/2026).
 * A redução poupa dados; o servidor confere tudo de novo e pode recusar a foto mesmo assim.
 */
export async function prepararFoto(arq: File): Promise<FotoPronta> {
  const cab = new Uint8Array(await arq.slice(0, 16).arrayBuffer());
  const v = validarArquivo({ nome: arq.name, tamanho: arq.size, cabecalho: cab });
  if (!v.ok) return v;

  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(arq, { imageOrientation: 'from-image' });
  } catch {
    // O aparelho não leu a imagem. WebP só segue convertido em JPEG (decisão de 03/12/2026, prova R1: o servidor recusa WebP).
    if (v.tipo === 'image/webp') return { ok: false, mensagem: MSG_WEBP_ILEGIVEL };
    // Se o arquivo já cabe no limite, o servidor decide.
    const msg = mensagemTamanho(arq.size);
    if (msg) return { ok: false, mensagem: msg };
    return { ok: true, blob: arq.slice(0, arq.size, v.tipo as TipoImagem), largura: 0, altura: 0, reduzida: false };
  }
  try {
    if (excedeMegapixels(bmp.width, bmp.height)) {
      return { ok: false, mensagem: `A imagem tem ${Math.round((bmp.width * bmp.height) / 1e6)} megapixels. O limite é 40. Tire a foto de novo com resolução menor.` };
    }
    const d = dimensoesReduzidas(bmp.width, bmp.height, LADO_MAX);
    const pequena = arq.size <= 1.5 * 1024 * 1024;
    if (!d.reduzida && pequena && v.tipo === 'image/jpeg') {
      return { ok: true, blob: arq.slice(0, arq.size, v.tipo), largura: bmp.width, altura: bmp.height, reduzida: false };
    }
    const tela = document.createElement('canvas');
    tela.width = d.largura;
    tela.height = d.altura;
    const ctx = tela.getContext('2d');
    if (!ctx) return { ok: false, mensagem: 'O aparelho não conseguiu preparar a foto. Tente de novo.' };
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, d.largura, d.altura);
    ctx.drawImage(bmp, 0, 0, d.largura, d.altura);
    const blob = await new Promise<Blob | null>((ok) => tela.toBlob(ok, 'image/jpeg', 0.86));
    if (!blob) return { ok: false, mensagem: 'O aparelho não conseguiu preparar a foto. Tente de novo.' };
    // Se reencodar ficou maior e o original serve, manda o original.
    if (blob.size > arq.size && arq.size <= 8 * 1024 * 1024 && !d.reduzida && v.tipo !== 'image/webp') {
      return { ok: true, blob: arq.slice(0, arq.size, v.tipo), largura: bmp.width, altura: bmp.height, reduzida: false };
    }
    const msg = mensagemTamanho(blob.size);
    if (msg) return { ok: false, mensagem: msg };
    return { ok: true, blob, largura: d.largura, altura: d.altura, reduzida: d.reduzida };
  } finally {
    bmp.close();
  }
}
