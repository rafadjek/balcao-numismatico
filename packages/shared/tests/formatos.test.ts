import { describe, expect, it } from 'vitest';
import {
  contemCodigoNum, diaDeBrasilia, extrairCodigoNum, extrairTodosCodigosNum, formatarCodigoNum, formatarData,
  formatarDataHora, formatarPreco, formatarReais, lerReais, precoPorPeca, validarCodigoNum, validarPreco
} from '../src/formatos';

describe('equivalente do teste 1: #NUM', () => {
  it('detecta e extrai o código', () => {
    expect(contemCodigoNum('Tenho interesse no #NUM-1234, ainda tem?')).toBe(true);
    expect(extrairCodigoNum('vendido #num-1005')).toEqual({ codigo: '#NUM-1005', numero: 1005 });
    expect(extrairCodigoNum('sem código aqui')).toBeNull();
    expect(extrairTodosCodigosNum('#NUM-1001 e #NUM-2002.')).toEqual([
      { codigo: '#NUM-1001', numero: 1001 }, { codigo: '#NUM-2002', numero: 2002 }
    ]);
  });
  it('só o número exato: sinal, 3 dígitos, colado em letras ou em outro número não valem', () => {
    expect(extrairCodigoNum('#NUM--1234')).toBeNull();
    expect(extrairCodigoNum('#NUM-123')).toBeNull();
    expect(extrairCodigoNum('#NUM-12a')).toBeNull();
    expect(extrairCodigoNum('#NUM-1234567890')).toBeNull();
    expect(extrairCodigoNum('X#NUM-1234')).toBeNull();
    expect(extrairCodigoNum('##NUM-1234')).toBeNull();
    expect(extrairCodigoNum('#NUM-1234x')).toBeNull();
    expect(extrairCodigoNum('#NUM-0000')).toBeNull();
    expect(extrairCodigoNum(null)).toBeNull();
    expect(extrairCodigoNum(42)).toBeNull();
  });
  it('o número nunca é negativo (o hífen não é sinal)', () => {
    expect(extrairCodigoNum('#NUM-1234')?.numero).toBe(1234);
    expect(extrairCodigoNum('(#NUM-1234)')?.numero).toBe(1234);
    expect(extrairCodigoNum('#NUM-1234-5')?.numero).toBe(1234);
  });
  it('validação exata e formatação', () => {
    expect(validarCodigoNum('#NUM-1234')).toEqual({ codigo: '#NUM-1234', numero: 1234 });
    expect(validarCodigoNum('#num-1234')?.codigo).toBe('#NUM-1234');
    for (const x of [' #NUM-1234', '#NUM-1234 ', '#NUM-1234\n', '#NUM- 1234', '1234', '#NUM-1.234', '#NUM-+1234']) {
      expect(validarCodigoNum(x), x).toBeNull();
    }
    expect(formatarCodigoNum(1001)).toBe('#NUM-1001');
    expect(() => formatarCodigoNum(12)).toThrow(RangeError);
    expect(() => formatarCodigoNum(-1234)).toThrow(RangeError);
    expect(() => formatarCodigoNum(1234.5)).toThrow(RangeError);
  });
});

describe('A44: dinheiro', () => {
  it('formata R$ 1.234,56', () => {
    expect(formatarReais(123456)).toBe('R$ 1.234,56');
    expect(formatarReais(100)).toBe('R$ 1,00');
    expect(formatarReais(5)).toBe('R$ 0,05');
    expect(formatarReais(0)).toBe('R$ 0,00');
    expect(formatarReais(100000000)).toBe('R$ 1.000.000,00');
    expect(formatarReais(99)).toBe('R$ 0,99');
    expect(() => formatarReais(-1)).toThrow(RangeError);
    expect(() => formatarReais(1.5)).toThrow(RangeError);
    expect(() => formatarReais(Number.NaN)).toThrow(RangeError);
  });
  it('preço ausente vira "A combinar"', () => {
    expect(formatarPreco(null)).toBe('A combinar');
    expect(formatarPreco(undefined)).toBe('A combinar');
    expect(formatarPreco(25000)).toBe('R$ 250,00');
  });
  it('lê o que o usuário digita', () => {
    expect(lerReais('R$ 1.234,56')).toBe(123456);
    expect(lerReais('1234,5')).toBe(123450);
    expect(lerReais('12')).toBe(1200);
    expect(lerReais('1.234')).toBe(123400);
    for (const x of ['', 'abc', '-5', '1,234', '1.23', '1,2,3', '12.34,00', 'R$', '1e3', ' ', '99999999999999999999']) {
      expect(lerReais(x), x).toBeNull();
    }
  });
  it('preço mínimo R$ 1,00 ou a combinar; zero e negativo recusados', () => {
    expect(validarPreco({ centavos: 100 })).toEqual({ ok: true, preco: { tipo: 'valor', centavos: 100 } });
    expect(validarPreco({ centavos: 99 })).toEqual({ ok: false, erro: 'PRECO_ABAIXO_DO_MINIMO' });
    expect(validarPreco({ centavos: 0 })).toEqual({ ok: false, erro: 'PRECO_ABAIXO_DO_MINIMO' });
    expect(validarPreco({ centavos: -100 })).toEqual({ ok: false, erro: 'PRECO_ABAIXO_DO_MINIMO' });
    for (const x of [1.5, Number.NaN, '100', null, undefined, Infinity]) {
      expect(validarPreco({ centavos: x })).toEqual({ ok: false, erro: 'PRECO_INVALIDO' });
    }
    expect(validarPreco({ aCombinar: true })).toEqual({ ok: true, preco: { tipo: 'a_combinar' } });
  });
});

describe('equivalente do teste 2: preço por peça do lote (R7)', () => {
  it('preço total ÷ quantidade, rotulado, sem custo médio, margem, lucro ou revenda', () => {
    expect(precoPorPeca(10000, 4)).toEqual({ centavos: 2500, exato: true, rotulo: 'R$ 25,00 por peça (preço total ÷ 4)' });
    expect(precoPorPeca(10000, 3)).toMatchObject({ centavos: 3333, exato: false });
    expect(precoPorPeca(10001, 2)?.centavos).toBe(5001); // meio para cima
    expect(precoPorPeca(10000, 1)?.centavos).toBe(10000);
    expect(precoPorPeca(null, 5)).toBeNull();
    expect(precoPorPeca(10000, 3)?.rotulo).not.toMatch(/custo|margem|lucro|revenda|m[ée]dio/i);
  });
  it('quantidade inválida é recusada', () => {
    for (const q of [0, -1, 1.5, Number.NaN, 100001]) expect(() => precoPorPeca(100, q)).toThrow(RangeError);
    expect(() => precoPorPeca(-1, 2)).toThrow(RangeError);
  });
});

describe('A44: datas em America/Sao_Paulo', () => {
  it('dd/mm/aaaa', () => {
    expect(formatarData('2026-12-01T15:00:00Z')).toBe('01/12/2026');
    expect(formatarDataHora('2026-12-01T15:05:00Z')).toBe('01/12/2026 12:05');
  });
  it('meia-noite do Brasil, não do UTC', () => {
    expect(formatarData('2026-12-02T02:30:00Z')).toBe('01/12/2026');
    expect(formatarData('2026-12-02T03:00:00Z')).toBe('02/12/2026');
    expect(diaDeBrasilia(new Date(Date.UTC(2026, 0, 1, 2, 59)))).toBe('2025-12-31');
    expect(formatarDataHora('2026-01-01T03:00:00Z')).toBe('01/01/2026 00:00');
  });
  it('não depende do fuso da máquina', () => {
    const antes = process.env.TZ;
    const resultados: string[] = [];
    try {
      for (const tz of ['UTC', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
        process.env.TZ = tz;
        resultados.push(formatarDataHora('2026-12-02T02:30:00Z'));
      }
    } finally {
      if (antes === undefined) delete process.env.TZ;
      else process.env.TZ = antes;
    }
    expect(new Set(resultados)).toEqual(new Set(['01/12/2026 23:30']));
  });
  it('entrada inválida lança', () => {
    expect(() => formatarData('lixo')).toThrow(RangeError);
  });
});
