/** HTML de /anuncio/:codigo: metadados escapados, sem contato, 404 real (plano 10). A SPA entra pelo modelo (index.html do build). */
export const escaparHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const MODELO_PADRAO = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Balcão</title></head><body><div id="raiz"></div></body></html>';

export interface MetaAnuncio { titulo: string; descricao: string; url: string; imagem: string | null; preco: string }

export function paginaAnuncio(modelo: string, m: MetaAnuncio): string {
  const t = escaparHtml(`${m.titulo} | Balcão`);
  const d = escaparHtml(`${m.preco}. ${m.descricao.replace(/\s+/g, ' ').trim()}`.slice(0, 200));
  const tags = [
    `<meta name="description" content="${d}">`, `<link rel="canonical" href="${escaparHtml(m.url)}">`,
    `<meta property="og:type" content="product">`, `<meta property="og:title" content="${escaparHtml(m.titulo.slice(0, 120))}">`,
    `<meta property="og:description" content="${d}">`, `<meta property="og:url" content="${escaparHtml(m.url)}">`,
    ...(m.imagem ? [`<meta property="og:image" content="${escaparHtml(m.imagem)}">`] : [])
  ].join('');
  const semTitulo = modelo.replace(/<title>[\s\S]*?<\/title>/i, '').replace(/<meta (name="description"|property="og:[a-z:]+")[^>]*>/gi, '');
  return semTitulo.replace(/<\/head>/i, `<title>${t}</title>${tags}</head>`);
}

/** Página para anúncio inexistente ou não público: 404 real, sem nenhum dado do anúncio e fora dos buscadores. */
export function paginaNaoEncontrada(modelo: string): string {
  const semTitulo = modelo.replace(/<title>[\s\S]*?<\/title>/i, '');
  return semTitulo.replace(/<\/head>/i, '<title>Anúncio não encontrado | Balcão</title><meta name="robots" content="noindex"></head>');
}
