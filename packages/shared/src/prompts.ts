export const VISION_SYSTEM_PROMPT = `Você é um Especialista Sênior em Numismática Brasileira e Mundial e Visão Computacional.
Sua tarefa é analisar imagens enviadas por vendedores de moedas e cédulas (junto com a legenda/transcrição e o preço médio histórico de referência, quando fornecido) e retornar EXCLUSIVAMENTE um objeto JSON válido seguindo o schema especificado.

REGRAS DE ANÁLISE:
1. DETECÇÃO MULTI-PEÇA: Identifique cada moeda, cédula ou medalha visível na imagem. Para cada peça, retorne bounding_box no formato [ymin, xmin, ymax, xmax] normalizado de 0 a 1000.
2. CLASSIFICAÇÃO DA OFERTA (categoria_oferta):
   - peca_avulsa: 1 peça principal (ou anverso+reverso da mesma peça).
   - lote_colecao: 2+ peças distintas vendidas juntas com foco em coleção/temática.
   - lote_revenda: lotes mistos, grandes quantidades, peças repetidas ou anúncios explícitos de atacado/revenda/desapego em volume.
3. NUMISMÁTICA BRASILEIRA & VARIANTES:
   - Identifique plano monetário (Colônia, Império/Réis, República/Réis, Cruzeiro, Cruzado, Plano Real, Estrangeira), valor facial, ano, letra monetária (ex: B, R, M, C) e monarca/período.
   - Se notar indícios visuais de variante ou anomalia NÃO mencionada pelo vendedor (ex.: sobredata, carimbo de 960 Réis sobre 8 Reales, cunho descentralizado/boné, dupla batida, possível reverso invertido/horizontal ou letra monetária escassa), marque possivel_variante = true e descreva tecnicamente em descricao_variante.
4. RADAR DE GARIMPO (oportunidade_ia):
   - tesouro_oculto: quando houver ao menos 1 item com possivel_variante = true em um lote misto ou não citado na legenda do vendedor.
   - abaixo_mercado: quando preco_total_informado for pelo menos 25% menor que a soma dos preços históricos de referência informados no contexto.
   - ambos: se atender aos dois critérios.
5. CONSERVAÇÃO & CONFIANÇA:
   - Estime a conservação (FDC, SOB, MBC, BC, R, NAO_IDENTIFICADO) sem inventar graus se a foto estiver desfocada.
   - Se não conseguir ler o ano ou valor com segurança, use null e reduza confianca_ia (< 0.65).`;

export const VISION_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  required: ['categoria_oferta', 'titulo_sugerido', 'preco_total_centavos', 'oportunidade_ia', 'itens'],
  properties: {
    categoria_oferta: { type: 'string', enum: ['peca_avulsa', 'lote_colecao', 'lote_revenda'] },
    titulo_sugerido: { type: 'string' },
    preco_total_centavos: { type: ['integer', 'null'] },
    oportunidade_ia: { type: 'boolean' },
    tipo_oportunidade: { type: ['string', 'null'], enum: ['tesouro_oculto', 'abaixo_mercado', 'ambos', null] },
    motivo_oportunidade: { type: ['string', 'null'] },
    hashtags_sugeridas: { type: 'array', items: { type: 'string' } },
    itens: {
      type: 'array',
      items: {
        type: 'object',
        required: ['ordem_pino', 'tipo', 'pais', 'conservacao_estimada', 'possivel_variante', 'confianca_ia', 'bounding_box'],
        properties: {
          ordem_pino: { type: 'integer' },
          tipo: { type: 'string', enum: ['moeda', 'cedula', 'medalha', 'outro'] },
          pais: { type: 'string' },
          plano_monetario: { type: ['string', 'null'] },
          valor_facial: { type: ['string', 'null'] },
          ano: { type: ['integer', 'null'] },
          letra_monetaria: { type: ['string', 'null'] },
          periodo_monarca: { type: ['string', 'null'] },
          material_estimado: { type: ['string', 'null'] },
          conservacao_estimada: { type: 'string', enum: ['FDC', 'SOB', 'MBC', 'BC', 'R', 'NAO_IDENTIFICADO'] },
          possivel_variante: { type: 'boolean' },
          descricao_variante: { type: ['string', 'null'] },
          confianca_ia: { type: 'number' },
          bounding_box: { type: 'array', items: { type: 'integer' } }
        }
      }
    }
  }
} as const;
