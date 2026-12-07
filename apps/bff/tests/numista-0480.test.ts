import { describe, expect, it } from 'vitest';
import { emissorNumista, materialPt, procurarFicha } from '../src/numista.ts';
import type { Banco, FuncaoRpc, RespostaRpc } from '../src/portas.ts';
import { executarNumista } from '../src/tick.ts';

/** API do Numista falsa: /types (busca) e /types/{id} (ficha), com as respostas reais de 07/12/2026 resumidas. */
const json = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
const BUSCA_1_REAL_1998 = { count: 7, types: [
  { id: 4049, title: '1 Centavo (Cabral)', min_year: 1998, max_year: 2004 },
  { id: 11096, title: '1 Real (Human Rights)', min_year: 1998, max_year: 1998 },
  { id: 284565, title: '1 Real (Pattern)', min_year: 1998, max_year: 1998 },
  { id: 3817, title: '1 Real', min_year: 1998, max_year: 1999 }
] };
const BIMETAL = { composition: { text: 'Bimetallic: copper-nickel centre in nickel brass ring' }, weight: 7.84, size: 27 };
function numista(rotas: Record<string, Response | (() => Response)>) {
  const chamadas: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    chamadas.push({ url: String(url), init });
    const u = new URL(String(url));
    const r = rotas[u.pathname.replace('/v3', '')];
    if (!r) return json(404, {});
    return typeof r === 'function' ? r() : r.clone();
  }) as typeof fetch;
  return { f, chamadas };
}
const CHAVE = 'n'.repeat(40);

describe('numista: escolha da ficha', () => {
  it('1 real 1998: tira o ensaio, compara a comum com a comemorativa (iguais) e fica com a comum; chave só no cabeçalho', async () => {
    const api = numista({ '/types': json(200, BUSCA_1_REAL_1998), '/types/3817': json(200, BIMETAL), '/types/11096': json(200, BIMETAL) });
    const r = await procurarFicha({ chave: CHAVE, fetch: api.f }, { pais: 'Brasil', denominacao: '1 real', ano: 1998 });
    expect(r).toEqual({ situacao: 'achado', consultas: 3, ficha: { numista_id: 3817, material: 'Bimetálica', peso_g: 7.84, diametro_mm: 27 } });
    const busca = new URL(api.chamadas[0]!.url);
    expect(busca.searchParams.get('issuer')).toBe('bresil');
    expect(busca.searchParams.get('year')).toBe('1998');
    expect(busca.searchParams.get('category')).toBe('coin');
    expect(api.chamadas.every((c) => !c.url.includes(CHAVE) && (c.init.headers as Record<string, string>)['Numista-API-Key'] === CHAVE)).toBe(true);
  });

  it('candidatas com dados diferentes: não grava (na dúvida, nada)', async () => {
    const api = numista({ '/types': json(200, BUSCA_1_REAL_1998), '/types/3817': json(200, BIMETAL), '/types/11096': json(200, { ...BIMETAL, weight: 10 }) });
    expect(await procurarFicha({ chave: CHAVE, fetch: api.f }, { pais: 'Brasil', denominacao: '1 Real', ano: 1998 })).toEqual({ situacao: 'nao_achado', consultas: 3 });
  });

  it('acento e maiúsculas não atrapalham; ano fora da faixa e outra denominação não contam', async () => {
    const api = numista({
      '/types': json(200, { types: [{ id: 14483, title: '500 Réis (Regente Feijó, thin planchet, wide rim)', min_year: 1935, max_year: 1935 },
        { id: 14493, title: '2000 Réis (Duke of Caxias)', min_year: 1935, max_year: 1935 }, { id: 1, title: '500 Réis', min_year: 1936, max_year: 1938 }] }),
      '/types/14483': json(200, { composition: { text: 'Aluminium bronze' }, weight: 4, size: 22.5 })
    });
    expect(await procurarFicha({ chave: CHAVE, fetch: api.f }, { pais: 'BRASIL', denominacao: '500 reis', ano: 1935 }))
      .toEqual({ situacao: 'achado', consultas: 2, ficha: { numista_id: 14483, material: 'Bronze-alumínio', peso_g: 4, diametro_mm: 22.5 } });
  });

  it('país fora da lista não gasta consulta; nada parecido = não achado; 429 = cota; falha de rede = erro', async () => {
    const nada = numista({});
    expect(await procurarFicha({ chave: CHAVE, fetch: nada.f }, { pais: 'Atlântida', denominacao: '1 real', ano: 1998 })).toEqual({ situacao: 'nao_achado', consultas: 0 });
    expect(nada.chamadas).toHaveLength(0);
    expect(await procurarFicha({ chave: CHAVE, fetch: numista({ '/types': json(200, { types: [] }) }).f }, { pais: 'Brasil', denominacao: '7 reais', ano: 2000 }))
      .toEqual({ situacao: 'nao_achado', consultas: 1 });
    expect(await procurarFicha({ chave: CHAVE, fetch: numista({ '/types': json(429, {}) }).f }, { pais: 'Brasil', denominacao: '1 real', ano: 1998 }))
      .toEqual({ situacao: 'cota', consultas: 1 });
    const rede = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    expect(await procurarFicha({ chave: CHAVE, fetch: rede }, { pais: 'Brasil', denominacao: '1 real', ano: 1998 })).toEqual({ situacao: 'erro', consultas: 1 });
  });

  it('muitas candidatas: fica com a comum (1 real 2014); com versão de prata no meio, não grava (100 escudos 1990); apelido entre aspas', async () => {
    const olimp = (n: number) => ({ id: 900 + n, title: `1 Real (Olympic Games Rio 2016 - ${n})`, min_year: 2014, max_year: 2014 });
    const api = numista({ '/types': json(200, { types: [{ id: 619, title: '1 Real', min_year: 2002, max_year: 2026 }, olimp(1), olimp(2), olimp(3), olimp(4)] }),
      '/types/619': json(200, { composition: { text: 'Bimetallic: stainless steel centre in bronze-plated steel ring' }, weight: 7, size: 27 }) });
    expect(await procurarFicha({ chave: CHAVE, fetch: api.f }, { pais: 'Brasil', denominacao: '1 real', ano: 2014 }))
      .toEqual({ situacao: 'achado', consultas: 2, ficha: { numista_id: 619, material: 'Bimetálica', peso_g: 7, diametro_mm: 27 } });
    const esc = (t: string, i: number) => ({ id: i, title: t, min_year: 1990, max_year: 1990 });
    const pt = numista({ '/types': json(200, { types: [esc('100 Escudos', 1), esc('100 Escudos (Star Navigation)', 2), esc('100 Escudos (Star Navigation; Silver)', 3),
      esc('100 Escudos (Star Navigation, Gold)', 4), esc('100 Escudos (Camilo)', 5)] }) });
    expect(await procurarFicha({ chave: CHAVE, fetch: pt.f }, { pais: 'Portugal', denominacao: '100 escudos', ano: 1990 })).toEqual({ situacao: 'nao_achado', consultas: 1 });
    const us = numista({ '/types': json(200, { types: [{ id: 3, title: '1 Cent "Lincoln Memorial Cent" (copper plated zinc)', min_year: 1982, max_year: 2008 }] }),
      '/types/3': json(200, { composition: { text: 'Copper plated zinc' }, weight: 2.5, size: 19.05 }) });
    expect(await procurarFicha({ chave: CHAVE, fetch: us.f }, { pais: 'Estados Unidos', denominacao: '1 cent', ano: 1990 }))
      .toEqual({ situacao: 'achado', consultas: 2, ficha: { numista_id: 3, material: 'Cobre', peso_g: 2.5, diametro_mm: 19.05 } });
  });

  it('material desconhecido fica de fora (nunca em inglês); peso e diâmetro absurdos são ignorados', async () => {
    expect(materialPt('Unobtainium')).toBeUndefined();
    expect(materialPt('Copper-nickel')).toBe('Cuproníquel');
    expect(emissorNumista('Estados Unidos')).toBe('etats-unis');
    const api = numista({ '/types': json(200, { types: [{ id: 9, title: '1 Peso', min_year: 1990, max_year: 2000 }] }), '/types/9': json(200, { composition: { text: 'Unobtainium' }, weight: -3, size: 25 }) });
    expect(await procurarFicha({ chave: CHAVE, fetch: api.f }, { pais: 'México', denominacao: '1 peso', ano: 1995 }))
      .toEqual({ situacao: 'achado', consultas: 2, ficha: { numista_id: 9, diametro_mm: 25 } });
  });
});

describe('numista no tick', () => {
  function banco(itens: unknown[]) {
    const chamadas: Array<{ fn: FuncaoRpc; dados: Record<string, unknown> }> = [];
    const b: Banco = {
      async chamar(fn, _h, _c, dados): Promise<RespostaRpc> {
        chamadas.push({ fn, dados });
        return fn === 'numista_pendentes' ? { status: 200, corpo: { itens } } : { status: 200, corpo: { ok: true } };
      }
    };
    return { b, chamadas };
  }

  it('grava achado e não achado com as consultas feitas; para na cota', async () => {
    const api = numista({ '/types': json(200, BUSCA_1_REAL_1998), '/types/3817': json(200, BIMETAL), '/types/11096': json(200, BIMETAL) });
    const { b, chamadas } = banco([{ chave: 'brasil|1 real|1998', pais: 'Brasil', denominacao: '1 real', ano: 1998 }, { chave: 'x|1 real|1998', pais: 'Atlântida', denominacao: '1 real', ano: 1998 }]);
    expect(await executarNumista({ banco: b, log: () => {}, numista: { chave: CHAVE, fetch: api.f } }, 'req-1')).toBe(1);
    expect(chamadas.map((c) => c.fn)).toEqual(['numista_pendentes', 'numista_gravar', 'numista_gravar']);
    expect(chamadas[1]!.dados).toEqual({ chave: 'brasil|1 real|1998', situacao: 'achado', consultas: 3, numista_id: 3817, material: 'Bimetálica', peso_g: 7.84, diametro_mm: 27 });
    expect(chamadas[2]!.dados).toEqual({ chave: 'x|1 real|1998', situacao: 'nao_achado', consultas: 0 });

    expect(chamadas[0]!.dados).toEqual({ limite: 1 });
    const cota = banco([{ chave: 'a|1 real|1998', pais: 'Brasil', denominacao: '1 real', ano: 1998 }]);
    const eventos: unknown[] = [];
    await executarNumista({ banco: cota.b, log: (e) => eventos.push(e), numista: { chave: CHAVE, fetch: numista({ '/types': json(429, {}) }).f } }, 'req-2');
    expect(cota.chamadas.map((c) => c.fn)).toEqual(['numista_pendentes', 'numista_gravar']);
    expect(cota.chamadas[1]!.dados).toMatchObject({ situacao: 'cota' });
    expect(eventos).toEqual([{ evento: 'numista_cota' }]);
  });

  it('prazo total esgotado: para sem pedir mais nada (erro, devolve a reserva)', async () => {
    const api = numista({ '/types': json(200, BUSCA_1_REAL_1998) });
    expect(await procurarFicha({ chave: CHAVE, fetch: api.f, prazoMs: 0 }, { pais: 'Brasil', denominacao: '1 real', ano: 1998 })).toEqual({ situacao: 'erro', consultas: 0 });
    expect(api.chamadas).toHaveLength(0);
  });
});
