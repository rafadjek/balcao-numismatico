/**
 * Simulador do processador de fotos (L1g, pronto para L3B1). NÃO decodifica imagem: confere a assinatura
 * (magic bytes) e devolve medidas fictícias e determinísticas no formato esperado pelo BFF.
 * Recusa HTML/SVG/EXE (422); `X-Simular-Falha: 503` simula o processador fora do ar.
 */
import { createHash } from 'node:crypto';
import { executarComoPrograma, responder, subir, type Pedido, type Simulador } from '../auth/base.ts';

export type Tipo = 'jpeg' | 'png' | 'webp';

export function tipoPorAssinatura(b: Buffer): Tipo | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

export async function iniciarSimulador(porta = 0): Promise<Simulador> {
  return subir((p: Pedido) => {
    if (p.req.headers['x-simular-falha'] === '503') return responder(p.res, 503, { erro: 'processador indisponível (simulado)' });
    if (p.metodo !== 'POST' || p.caminho !== '/processar-foto') return responder(p.res, 404, { erro: 'não encontrado' });
    const tipo = tipoPorAssinatura(p.corpo);
    if (!tipo) return responder(p.res, 422, { erro: 'imagem inválida' });
    const sha = createHash('sha256').update(p.corpo).digest('hex');
    return responder(p.res, 200, {
      tipo,
      largura: 1600,
      altura: 1200,
      tamanho_1600: 200_000,
      tamanho_480: 35_000,
      dhash: sha.slice(0, 64),
      sha_pixels: sha
    });
  }, porta);
}

await executarComoPrograma('processador', import.meta.url, iniciarSimulador);
