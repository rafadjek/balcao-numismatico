/**
 * Simulador do processador de fotos (L1g, pronto para L3B1). NÃO decodifica imagem: confere a assinatura
 * (magic bytes) e devolve medidas fictícias e determinísticas no formato esperado pelo BFF.
 * Recusa HTML/SVG/EXE (422); `X-Simular-Falha: 503` simula o processador fora do ar.
 */
import { createHash } from 'node:crypto';
import { ASSINATURA_HEX } from '../../../packages/foto/src/assinatura.ts';
import { executarComoPrograma, responder, subir, type Pedido, type Simulador } from '../auth/base.ts';

export type Tipo = 'jpeg' | 'png' | 'webp';

/** WebP fictício (cabeçalho RIFF/WEBP + enchimento) com exatamente `n` bytes. */
export function webpFicticio(n: number, semente: string): Buffer {
  const b = Buffer.alloc(n, 0x57);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(n - 8, 4); b.write('WEBP', 8, 'latin1'); b.write(semente.slice(0, 16), 12, 'latin1');
  return b;
}

export function tipoPorAssinatura(b: Buffer): Tipo | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

/** ASSINATURA_HEX caracteres a partir do SHA do arquivo (o A20 de verdade é testado em packages/foto e no banco). */
export function assinaturaFicticia(sha: string): string {
  let s = '';
  for (let i = 0; s.length < ASSINATURA_HEX; i++) s += createHash('sha256').update(`${sha}:${i}`).digest('hex');
  return s.slice(0, ASSINATURA_HEX);
}

export async function iniciarSimulador(porta = 0): Promise<Simulador> {
  return subir((p: Pedido) => {
    if (p.req.headers['x-simular-falha'] === '503') return responder(p.res, 503, { erro: 'processador indisponível (simulado)' });
    if (p.metodo !== 'POST' || p.caminho !== '/processar-foto') return responder(p.res, 404, { erro: 'não encontrado' });
    const tipo = tipoPorAssinatura(p.corpo);
    // Só JPEG e PNG (prova R1, 03/12/2026: o WebP estoura a memória da Edge Function; o navegador converte para JPEG).
    if (!tipo || tipo === 'webp') return responder(p.res, 422, { erro: 'imagem inválida' });
    const sha = createHash('sha256').update(p.corpo).digest('hex');
    return responder(p.res, 200, {
      tipo,
      largura: 1600,
      altura: 1200,
      tamanho_1600: 200_000,
      tamanho_480: 35_000,
      // Assinatura do A20 fictícia, derivada do conteúdo: o mesmo arquivo dá a mesma assinatura; outro, uma aleatória.
      assinatura: assinaturaFicticia(sha),
      sha_pixels: sha,
      webp_1600_b64: webpFicticio(200_000, sha).toString('base64'),
      webp_480_b64: webpFicticio(35_000, sha).toString('base64')
    });
  }, porta);
}

await executarComoPrograma('processador', import.meta.url, iniciarSimulador);
