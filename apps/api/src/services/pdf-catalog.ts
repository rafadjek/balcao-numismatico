import { AnuncioCompleto, formatarBRL, gerarLinkWhatsApp } from '@balcao/shared';

export function gerarCatalogoDiarioHTML(anunciosAtivos: AnuncioCompleto[]): string {
  const dataHoje = new Date().toLocaleDateString('pt-BR');
  const lotesRevenda = anunciosAtivos.filter((a) => a.categoria_oferta === 'lote_revenda');
  const demais = anunciosAtivos.filter((a) => a.categoria_oferta !== 'lote_revenda');

  const renderCard = (a: AnuncioCompleto) => {
    const link = gerarLinkWhatsApp(a.vendedor.telefone_e164, a.codigo_num, a.titulo);
    return `
      <div style="border:1px solid #B4833E;padding:12px;margin-bottom:10px;border-radius:8px;">
        <strong>${a.codigo_num} — ${a.titulo}</strong><br/>
        <span>Valor: ${formatarBRL(a.preco_total_centavos)} | Peças: ${a.qtd_itens_detectados}</span><br/>
        <a href="${link}" style="color:#15803D;font-weight:bold;">Falar no WhatsApp com ${a.vendedor.nome_exibicao}</a>
      </div>
    `;
  };

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Catálogo Diário - ${dataHoje}</title></head>
<body style="font-family:sans-serif;background:#F8F7F4;color:#111215;padding:24px;">
  <h1>Balcão Numismático — Catálogo do Dia (${dataHoje})</h1>
  <h2>🤝 Lotes para Revenda</h2>
  ${lotesRevenda.map(renderCard).join('') || '<p>Sem lotes de revenda hoje.</p>'}
  <h2>🪙 Peças Avulsas e Coleções</h2>
  ${demais.map(renderCard).join('') || '<p>Sem peças avulsas hoje.</p>'}
</body>
</html>`;
}
