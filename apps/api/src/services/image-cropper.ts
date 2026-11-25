import { ItemVisaoIA } from '@balcao/shared';

export interface CropResult {
  ordem_pino: number;
  normalizedBox: [number, number, number, number];
  pixelBox: { top: number; left: number; width: number; height: number };
  cropUrl: string;
}

export function converterBoundingBoxParaPixels(
  box: [number, number, number, number],
  imageWidth = 1200,
  imageHeight = 1200
): { top: number; left: number; width: number; height: number } {
  const [ymin, xmin, ymax, xmax] = box;
  const left = Math.max(0, Math.round((xmin / 1000) * imageWidth));
  const top = Math.max(0, Math.round((ymin / 1000) * imageHeight));
  const width = Math.max(1, Math.round(((xmax - xmin) / 1000) * imageWidth));
  const height = Math.max(1, Math.round(((ymax - ymin) / 1000) * imageHeight));
  return { top, left, width, height };
}

export async function gerarRecortesCarrossel(
  codigoNum: string,
  imagemPrincipalUrl: string,
  itens: ItemVisaoIA[]
): Promise<{ overviewUrl: string; crops: CropResult[] }> {
  const slug = codigoNum.replace('#', '');
  const crops: CropResult[] = itens.map((item) => ({
    ordem_pino: item.ordem_pino,
    normalizedBox: item.bounding_box,
    pixelBox: converterBoundingBoxParaPixels(item.bounding_box),
    cropUrl: `${imagemPrincipalUrl}?crop=${slug}-pino-${item.ordem_pino}`
  }));

  return {
    overviewUrl: `${imagemPrincipalUrl}?overview=${slug}`,
    crops
  };
}
