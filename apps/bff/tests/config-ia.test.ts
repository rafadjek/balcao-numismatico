import { describe, expect, it } from 'vitest';
import { configIa, GEMINI_MODELOS_PADRAO } from '../src/config.ts';

/** Chaves fictícias nos dois formatos do Google; nenhuma é real. */
describe('configIa (M2)', () => {
  it('aceita o formato antigo (AIza...) e o novo do AI Studio (AQ. com ponto)', () => {
    expect(configIa(`AIza${'x'.repeat(35)}`, undefined)).toEqual({ chave: `AIza${'x'.repeat(35)}`, modelos: GEMINI_MODELOS_PADRAO });
    expect(configIa(`AQ.Ab8${'y'.repeat(47)}`, '')?.chave).toBe(`AQ.Ab8${'y'.repeat(47)}`);
  });
  it('recusa vazio, curto, com espaço, barra ou outro tipo', () => {
    for (const c of ['', 'curta', `AQ.${'z'.repeat(20)} x`, `AQ/${'z'.repeat(30)}`, 123, undefined]) expect(configIa(c, undefined)).toBeNull();
  });
});
