import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  BoundingBoxSchema,
  CategoriaOfertaSchema,
  ItemVisaoIASchema,
  VisaoIAResponseSchema,
  WhatsAppInboundSchema
} from '@balcao/shared';

const itemValido = {
  ordem_pino: 1,
  tipo: 'moeda',
  pais: 'Brasil',
  plano_monetario: null,
  valor_facial: null,
  ano: 1868,
  conservacao_estimada: 'MBC',
  possivel_variante: false,
  bounding_box: [0, 0, 500, 500],
  confianca_ia: 0.9
};

const respostaValida = {
  categoria_oferta: 'peca_avulsa',
  titulo_sugerido: 'Moeda 960 Réis 1868',
  preco_total_centavos: 12000,
  oportunidade_ia: false,
  itens: [itemValido]
};

describe('Schemas Zod — contratos de validação', () => {
  it('aceita a mensagem mínima do WhatsApp e aplica os valores padrão', () => {
    const r = WhatsAppInboundSchema.parse({ messageId: 'm1', chatId: 'c1', senderPhone: '5511999990000' });
    expect(r.isGroup).toBe(false);
    expect(r.fromMe).toBe(false);
    expect(r.text).toBeUndefined();
  });

  it('mantém valores explícitos em vez do padrão', () => {
    const r = WhatsAppInboundSchema.parse({
      messageId: 'm1', chatId: 'c1', senderPhone: '1', isGroup: true, fromMe: true
    });
    expect(r.isGroup).toBe(true);
    expect(r.fromMe).toBe(true);
  });

  it('recusa campos obrigatórios ausentes e tipos errados, com o formato de erro 400 da API', () => {
    const r = WhatsAppInboundSchema.safeParse({ messageId: 123, chatId: 'c1' });
    expect(r.success).toBe(false);
    if (!r.success) {
      const plano = z.flattenError(r.error);
      expect(plano.formErrors).toEqual([]);
      expect(Object.keys(plano.fieldErrors).sort()).toEqual(['messageId', 'senderPhone']);
      expect(plano.fieldErrors.messageId?.length).toBeGreaterThan(0);
    }
  });

  it('recusa corpo que não é objeto', () => {
    expect(WhatsAppInboundSchema.safeParse(null).success).toBe(false);
    expect(WhatsAppInboundSchema.safeParse('texto').success).toBe(false);
    expect(WhatsAppInboundSchema.safeParse([]).success).toBe(false);
  });

  it('descarta chaves extras (objeto não estrito, comportamento preservado) sem vazá-las', () => {
    const r = WhatsAppInboundSchema.parse({
      messageId: 'm1', chatId: 'c1', senderPhone: '1', intruso: 'x', __proto__: { admin: true }
    });
    expect(Object.keys(r)).not.toContain('intruso');
    expect((r as Record<string, unknown>).admin).toBeUndefined();
  });

  it('timestamp aceita só número (sem coerção de datas em texto)', () => {
    const base = { messageId: 'm1', chatId: 'c1', senderPhone: '1' };
    expect(WhatsAppInboundSchema.safeParse({ ...base, timestamp: 1733000000 }).success).toBe(true);
    expect(WhatsAppInboundSchema.safeParse({ ...base, timestamp: '2026-12-01' }).success).toBe(false);
    expect(WhatsAppInboundSchema.safeParse({ ...base, timestamp: new Date() }).success).toBe(false);
  });

  it('VisaoIAResponse: hashtags assume [] quando ausente e mantém as enviadas', () => {
    const sem = VisaoIAResponseSchema.parse(respostaValida);
    expect(sem.hashtags_sugeridas).toEqual([]);
    const com = VisaoIAResponseSchema.parse({ ...respostaValida, hashtags_sugeridas: ['#a'] });
    expect(com.hashtags_sugeridas).toEqual(['#a']);
  });

  it('VisaoIAResponse: aceita nulo e ausente nos campos opcionais, recusa undefined nos nulos obrigatórios', () => {
    expect(VisaoIAResponseSchema.safeParse({ ...respostaValida, tipo_oportunidade: null }).success).toBe(true);
    expect(VisaoIAResponseSchema.safeParse({ ...respostaValida, preco_total_centavos: null }).success).toBe(true);
    const { preco_total_centavos: _p, ...semPreco } = respostaValida;
    expect(VisaoIAResponseSchema.safeParse(semPreco).success).toBe(false);
  });

  it('VisaoIAResponse: limites (título 140, lista de itens não vazia, inteiros)', () => {
    expect(VisaoIAResponseSchema.safeParse({ ...respostaValida, titulo_sugerido: 'a'.repeat(140) }).success).toBe(true);
    expect(VisaoIAResponseSchema.safeParse({ ...respostaValida, titulo_sugerido: 'a'.repeat(141) }).success).toBe(false);
    expect(VisaoIAResponseSchema.safeParse({ ...respostaValida, itens: [] }).success).toBe(false);
    expect(VisaoIAResponseSchema.safeParse({ ...respostaValida, preco_total_centavos: 10.5 }).success).toBe(false);
  });

  it('Item: confiança entre 0 e 1, ordem >= 1, ano inteiro, enums fechados', () => {
    expect(ItemVisaoIASchema.safeParse(itemValido).success).toBe(true);
    expect(ItemVisaoIASchema.safeParse({ ...itemValido, confianca_ia: 1.01 }).success).toBe(false);
    expect(ItemVisaoIASchema.safeParse({ ...itemValido, confianca_ia: -0.1 }).success).toBe(false);
    expect(ItemVisaoIASchema.safeParse({ ...itemValido, ordem_pino: 0 }).success).toBe(false);
    expect(ItemVisaoIASchema.safeParse({ ...itemValido, ano: 1868.5 }).success).toBe(false);
    expect(ItemVisaoIASchema.safeParse({ ...itemValido, tipo: 'selo' }).success).toBe(false);
    expect(ItemVisaoIASchema.safeParse({ ...itemValido, conservacao_estimada: 'XX' }).success).toBe(false);
  });

  it('Item: recusa NaN e Infinity', () => {
    expect(ItemVisaoIASchema.safeParse({ ...itemValido, confianca_ia: NaN }).success).toBe(false);
    expect(ItemVisaoIASchema.safeParse({ ...itemValido, ordem_pino: Infinity }).success).toBe(false);
  });

  it('BoundingBox: tupla de exatamente 4 inteiros entre 0 e 1000', () => {
    expect(BoundingBoxSchema.safeParse([0, 10, 500, 1000]).success).toBe(true);
    expect(BoundingBoxSchema.safeParse([0, 10, 500]).success).toBe(false);
    expect(BoundingBoxSchema.safeParse([0, 10, 500, 1000, 1]).success).toBe(false);
    expect(BoundingBoxSchema.safeParse([0, 10, 500, 1001]).success).toBe(false);
    expect(BoundingBoxSchema.safeParse([0, 1.5, 500, 10]).success).toBe(false);
  });

  it('enum de categoria recusa valor desconhecido e valor não textual', () => {
    expect(CategoriaOfertaSchema.safeParse('lote_revenda').success).toBe(true);
    expect(CategoriaOfertaSchema.safeParse('outra').success).toBe(false);
    expect(CategoriaOfertaSchema.safeParse(1).success).toBe(false);
  });
});
