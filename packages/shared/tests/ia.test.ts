import { describe, expect, it } from 'vitest';
import { filtrarSugestaoIa, filtrarTermosIa } from '../src/dominio/ia';
import { SugestaoIaS } from '../src/contratos';

describe('IA por foto: lista branca (A56) e recorte (A61)', () => {
  it('sucesso: copia só os campos permitidos e passa no contrato', () => {
    const s = filtrarSugestaoIa({
      tipo: 'moeda', titulo: '1 Real 1994 Brasil', campos: { pais: 'Brasil', denominacao: '1 Real', ano: 1994, material: 'aço inoxidável' }, conservacao: 'MBC',
      preco: 'R$ 50', valor_mercado: 120, raridade: 'R3', autentica: true, oportunidade: 'compre já'
    });
    expect(s).toEqual({ tipo: 'moeda', titulo: '1 Real 1994 Brasil', campos: { pais: 'Brasil', denominacao: '1 Real', ano: 1994, material: 'aço inoxidável' }, conservacao: 'MBC', pecas: [] });
    expect(SugestaoIaS.safeParse(s).success).toBe(true);
  });

  it('texto que fala de preço, raridade, oportunidade ou autenticidade é descartado', () => {
    for (const titulo of ['Moeda rara de 1 Real', 'Ótima oportunidade 1 real', '1 Real autêntico', 'Vale R$ 50', 'Peça valiosa', 'Preço de mercado baixo', 'Falsificação 1994']) {
      expect(filtrarSugestaoIa({ titulo })?.titulo, titulo).toBeUndefined();
    }
  });

  it('valores fora da lista (tipo, conservação) e campos fora do formato somem', () => {
    expect(filtrarSugestaoIa({ tipo: 'joia', conservacao: 'excelente', campos: { ano: 99999, pais: 'x'.repeat(61) } })).toBeNull();
    expect(filtrarSugestaoIa({ campos: { ano: '1994' } })?.campos.ano).toBe(1994);
  });

  it('resposta inválida ou vazia = null (conta como inválida, A54)', () => {
    for (const v of [null, 'texto', 42, [], {}, { preco: 10 }]) expect(filtrarSugestaoIa(v)).toBeNull();
  });

  it('lote: pinos numerados com caixas válidas; caixa inválida vira foto inteira (A61)', () => {
    const s = filtrarSugestaoIa({
      pecas: [
        { descricao: '1 Real 1994', caixa: [0, 0, 500, 500] },
        { descricao: '50 Centavos 1995', caixa: [100, 600, 1200, 900] },
        { descricao: '10 Centavos', caixa: [10, 10, 15, 400] },
        { descricao: 'moeda rara', caixa: [0, 0, 100, 100] }
      ]
    });
    expect(s?.pecas).toEqual([
      { n: 1, descricao: '1 Real 1994', caixa: [0, 0, 500, 500] },
      { n: 2, descricao: '50 Centavos 1995', caixa: null },
      { n: 3, descricao: '10 Centavos', caixa: null }
    ]);
    expect(filtrarSugestaoIa({ titulo: 'Moeda', pecas: [{ descricao: 'só uma', caixa: [0, 0, 900, 900] }] })?.pecas).toEqual([]);
  });

  it('termos de busca: até 10, sem repetidos e sem termos de valor (A60)', () => {
    expect(filtrarTermosIa({ termos: ['1 real', '1 Real', 'Brasil', 'moeda rara', 'preço', '1994'] })).toEqual(['1 real', 'Brasil', '1994']);
    expect(filtrarTermosIa({ termos: Array.from({ length: 15 }, (_, i) => `t${i}`) })).toHaveLength(10);
    expect(filtrarTermosIa({ termos: [] })).toBeNull();
    expect(filtrarTermosIa('x')).toBeNull();
  });
});

describe('título montado pelo servidor (a IA não manda título desde 05/12/2026)', () => {
  it('denominação, ano e país, nesta ordem, com o que veio', () => {
    expect(filtrarSugestaoIa({ tipo: 'moeda', campos: { pais: 'Brasil', denominacao: '1 Real', ano: 1994 } })?.titulo).toBe('1 Real 1994 Brasil');
    expect(filtrarSugestaoIa({ tipo: 'cedula', campos: { pais: 'Brasil', denominacao: '1 Real' } })?.titulo).toBe('1 Real Brasil');
    expect(filtrarSugestaoIa({ tipo: 'selo', campos: {} })?.titulo).toBeUndefined();
    expect(filtrarSugestaoIa({ tipo: 'moeda', titulo: 'Título que veio', campos: { pais: 'Brasil' } })?.titulo).toBe('Título que veio');
  });
});
