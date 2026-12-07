import { describe, expect, it } from 'vitest';
import { faltaNaColecao, itemDoAlbum } from '../src/dominio/album';
import { filtrarSugestaoIa } from '../src/dominio/ia';
import { SugestaoIaS } from '../src/contratos';

describe('Radar de Garimpo: indício de variante da IA (0460)', () => {
  it('guarda o texto e a caixa do indício e passa no contrato', () => {
    const s = filtrarSugestaoIa({ tipo: 'moeda', campos: { ano: 1868 }, variante: { texto: 'Possível sobredata: 8 sobre 7 no ano', caixa: [100, 200, 300, 400] } });
    expect(s?.variante).toEqual({ texto: 'Possível sobredata: 8 sobre 7 no ano', caixa: [100, 200, 300, 400] });
    expect(SugestaoIaS.safeParse(s).success).toBe(true);
  });
  it('indício que fala de raridade, valor ou autenticidade é descartado; caixa ruim vira null', () => {
    for (const texto of ['Variante rara', 'Erro valioso', 'Variante autêntica', 'Oportunidade: reverso invertido']) {
      expect(filtrarSugestaoIa({ tipo: 'moeda', variante: { texto } })?.variante, texto).toBeUndefined();
    }
    expect(filtrarSugestaoIa({ tipo: 'moeda', variante: { texto: 'Reverso invertido', caixa: [1, 2] } })?.variante).toEqual({ texto: 'Reverso invertido', caixa: null });
    expect(filtrarSugestaoIa({ tipo: 'moeda', variante: 'sim' })?.variante).toBeUndefined();
    expect(filtrarSugestaoIa({ tipo: 'moeda', variante: { texto: 'ok' } })?.variante).toBeUndefined();
  });
});

describe('Meu Álbum: "Falta na sua coleção" (0460)', () => {
  it('casa quando todas as palavras do item estão no título, sem ligar para acento, maiúscula e plural', () => {
    expect(faltaNaColecao('1 cruzeiro 1945', 'Moeda de 1 Cruzeiro de 1945 bronze-alumínio')).toBe(true);
    expect(faltaNaColecao('960 réis', '960 Reis 1810 Patacão')).toBe(true);
    expect(faltaNaColecao('2 cruzeiros', '2 Cruzeiro 1944')).toBe(true);
    expect(faltaNaColecao('1 cruzeiro 1945', '1 Cruzeiro 1946')).toBe(false);
    expect(faltaNaColecao('1945', 'Lote 19450')).toBe(false);
    expect(faltaNaColecao('de', 'Moeda de prata')).toBe(false);
  });
  it('itemDoAlbum devolve o primeiro que casa', () => {
    expect(itemDoAlbum(['50 centavos 1957', '1 cruzeiro 1945'], '1 cruzeiro de 1945')).toBe('1 cruzeiro 1945');
    expect(itemDoAlbum([], 'qualquer')).toBeNull();
  });
});
