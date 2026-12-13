import { describe, expect, it, vi } from 'vitest';
import { INSTRUCAO_IA_ANUNCIO, INSTRUCAO_IA_ANUNCIO_TEXTO, filtrarSugestaoIa } from '@balcao/shared/dominio';
import { formatarFaixa } from '@balcao/shared/formatos';
import { buscarMetal } from '../src/metal.ts';
import { executarMetal } from '../src/tick.ts';
import { aposIdentificar, lerCtx, passoAnunciar } from '../src/robo-anunciar.ts';

const F = ['11111111-1111-4111-8111-111111111111'];
const resposta = (corpo: unknown, status = 200): typeof fetch => (async () => new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status })) as typeof fetch;
const BOA: Record<string, unknown> = { XAG: { symbol: 'XAG', currency: 'USD', price: 43.8455 }, XAU: { symbol: 'XAU', currency: 'USD', price: 3731.42 }, latest: { base: 'USD', rates: { BRL: 5.7373 } } };
const fontes = (m: Record<string, unknown>, status = 200): typeof fetch => (async (u: string) => resposta(m[/XAG|XAU|latest/.exec(u)![0]], status)('')) as unknown as typeof fetch;

describe('cotação do metal', () => {
  it('converte onça em centavos por grama', async () => {
    expect(await buscarMetal({ fetch: fontes(BOA) })).toEqual({ prata: 808.77, ouro: 68829.21 });
  });
  it('resposta estranha não vira cotação', async () => {
    const prata = BOA.XAG as object;
    for (const r of [{}, 'lixo', 'null', 'x'.repeat(6000), { ...prata, price: -1 }, { ...prata, price: '43' }, { ...prata, currency: 'EUR' }, { ...prata, symbol: 'XAU' }]) expect(await buscarMetal({ fetch: fontes({ ...BOA, XAG: r }) }), JSON.stringify(r).slice(0, 40)).toBeNull();
    for (const r of [{}, { base: 'EUR', rates: { BRL: 6 } }, { base: 'USD', rates: { BRL: 900 } }, { base: 'USD' }]) expect(await buscarMetal({ fetch: fontes({ ...BOA, latest: r }) }), JSON.stringify(r)).toBeNull();
    expect(await buscarMetal({ fetch: fontes(BOA, 500) })).toBeNull();
  });
  it('só busca quando o banco pede, e não grava sem cotação', async () => {
    const chamar = vi.fn(async (fn: string) => ({ status: 200, corpo: fn === 'metal_pendente' ? { pendente: true } : { ok: true } }));
    const banco = { chamar } as never; const log = vi.fn();
    expect(await executarMetal({ banco, log, metal: { fetch: fontes(BOA) } }, 'r1')).toBe(1);
    expect(chamar).toHaveBeenLastCalledWith('metal_gravar', null, { req_id: 'r1' }, { prata: 808.77, ouro: 68829.21 });
    chamar.mockClear();
    expect(await executarMetal({ banco, log, metal: { fetch: fontes({ ...BOA, latest: {} }) } }, 'r1')).toBe(0);
    expect(chamar).toHaveBeenCalledTimes(1);
    const naoPede = { chamar: vi.fn(async () => ({ status: 200, corpo: { pendente: false } })) } as never;
    const f = vi.fn(); expect(await executarMetal({ banco: naoPede, log, metal: { fetch: f as never } }, 'r1')).toBe(0); expect(f).not.toHaveBeenCalled();
  });
});

describe('faixa de mercado no robô', () => {
  const sug = { tipo: 'moeda', campos: { denominacao: '1000 Réis', ano: 1907, pais: 'Brasil' }, conservacao: 'MBC', pecas: [], texto: 'Moeda 1000 Réis 1907\nBrasil\nEstado: MBC' } as never;
  it('formata em reais inteiros', () => {
    expect(formatarFaixa(7263, 9400)).toBe('R$ 73 a R$ 94');
    expect(formatarFaixa(1130177, null)).toBe('a partir de R$ 11.302');
  });
  it('aparece na pergunta do valor, sobrevive ao banco e some quando a pessoa troca o texto', () => {
    const p = aposIdentificar({ f: F }, sug, true, [], 'R$ 73 a R$ 94');
    if (p.acao !== 'responder') throw new Error('esperava responder');
    expect(p.textos.join('\n')).toContain('Mercado (estimativa): *R$ 73 a R$ 94*');
    const x = lerCtx(JSON.parse(JSON.stringify(p.contexto)) as Record<string, unknown>);
    expect(x.v).toBe('R$ 73 a R$ 94');
    const t = passoAnunciar('anunciar_texto', x, 'Outra moeda bem diferente, de bronze');
    expect(JSON.stringify(t)).not.toContain('Mercado (estimativa)');
  });
  it('sem referência não muda nada; contexto adulterado é ignorado', () => {
    const p = aposIdentificar({ f: F }, sug, true);
    expect(JSON.stringify(p)).not.toContain('Mercado');
    for (const v of ['R$ 1 a R$ 2 *clique* http://x', 'a partir de tudo', 5, '']) expect(lerCtx({ f: F, v }).v).toBeUndefined();
  });
});

describe('IA: o que olhar na peça', () => {
  it('as duas instruções levam a lista e seguem proibindo valor e autenticidade', () => {
    for (const i of [INSTRUCAO_IA_ANUNCIO, INSTRUCAO_IA_ANUNCIO_TEXTO]) { expect(i).toContain('meia-lua'); expect(i).toContain('Nunca diga que o reverso está invertido'); expect(i).toMatch(/NUNCA fale de preço/); }
  });
  it('indício técnico passa; com valor ou raridade cai', () => {
    const b = { tipo: 'moeda', campos: { denominacao: '50 Centavos', ano: 2012 } };
    expect(filtrarSugestaoIa({ ...b, variante: { texto: 'Lê-se só "5" no reverso, sem o zero' } })?.variante?.texto).toContain('sem o zero');
    expect(filtrarSugestaoIa({ ...b, variante: { texto: 'Moeda rara que vale R$ 1.500' } })?.variante).toBeUndefined();
  });
});
