import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assinarChamada } from '../../../apps/agendador/src/assinatura.ts';
import { criarConta, entrar, http, montarAmbiente, novoIp, sha, type Ambiente, type Bff } from './ambiente.ts';

/** 0480 pela API real: o tick acha a ficha no Numista (simulado) e GET /api/anuncios/:codigo devolve os dados com ficha_numista. */
let a: Ambiente; let F: Bff;
const json = (corpo: unknown) => new Response(JSON.stringify(corpo), { status: 200, headers: { 'content-type': 'application/json' } });
const pedidos: string[] = [];
const fakeNumista = (async (url: string | URL) => {
  const u = new URL(String(url));
  pedidos.push(u.pathname);
  if (u.pathname === '/v3/types') return json({ types: [{ id: 3817, title: '1 Real', min_year: 1998, max_year: 1999 }] });
  if (u.pathname === '/v3/types/3817') return json({ composition: { text: 'Bimetallic: copper-nickel centre in nickel brass ring' }, weight: 7.84, size: 27 });
  return new Response('{}', { status: 404 });
}) as typeof fetch;

async function tick(): Promise<Record<string, number>> {
  const corpo = JSON.stringify({ lote: 5 });
  const c = await assinarChamada({ chave: a.env.TICK_HMAC as string, metodo: 'POST', caminho: '/api/interno/tick', corpo, agora: Date.now() });
  const r = await fetch(`${F.url}/api/interno/tick`, { method: 'POST', headers: { ...c, 'content-type': 'application/json', 'x-ip-teste': novoIp() }, body: corpo });
  expect(r.status).toBe(200);
  return ((await r.json()) as { contagens: Record<string, number> }).contagens;
}

beforeAll(async () => {
  a = await montarAmbiente();
  F = await a.criarBff({ env: { NUMISTA_API_KEY: 'n'.repeat(40) }, numista: { base: 'https://numista.teste/v3', fetch: fakeNumista } });
}, 300_000);
afterAll(async () => { await a?.encerrar(); });

describe('0480: ficha técnica pelo Numista na página do anúncio', () => {
  it('o tick grava a ficha e a rota pública marca o que veio do Numista (o que o vendedor informou fica dele)', async () => {
    const c = await criarConta(a, F, 'Pessoa Numista');
    const e = await entrar(F, c.email, c.senha);
    const hash = sha(e.cookie.split(';')[0]!.split('=').slice(1).join('='));
    const dados = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 1 real 1998', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 1500,
      quantidade: 1, replica: false, campos_dominio: { pais: 'Brasil', denominacao: '1 real', ano: 1998, material: 'Bimetálica do vendedor' } };
    const ctx = JSON.stringify({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
    const cr = (await a.adm.query<{ r: { status: number; corpo: Record<string, unknown> } }>(`SELECT api.anuncio_criar($1, $2::jsonb, $3::jsonb) AS r`, [hash, ctx, JSON.stringify(dados)])).rows[0]!.r;
    expect(cr.status, JSON.stringify(cr.corpo)).toBe(201);
    await a.adm.query(`UPDATE balcao.anuncio SET estado = 'ativo', aprovado_em = now() WHERE id = $1`, [cr.corpo.id]);
    const numero = Number((await a.adm.query<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [cr.corpo.id])).rows[0]!.numero);

    const antes = await http(F.url, 'GET', `/api/anuncios/NUM-${numero}`, { ip: novoIp() });
    expect(antes.status).toBe(200);
    expect(antes.json.ficha_numista).toBeNull();

    expect((await tick()).numista_fichas).toBe(1);
    expect(pedidos).toEqual(['/v3/types', '/v3/types/3817']);
    expect(F.log.some((l) => JSON.stringify(l).includes('n'.repeat(40)))).toBe(false);   // a chave nunca vai ao log

    const r = await http(F.url, 'GET', `/api/anuncios/NUM-${numero}`, { ip: novoIp() });
    const corpo = r.json as { campos_dominio: Record<string, unknown>; ficha_numista: string[] };
    expect(corpo.campos_dominio).toMatchObject({ material: 'Bimetálica do vendedor', peso_g: 7.84, diametro_mm: 27 });
    expect(corpo.ficha_numista).toEqual(['diametro_mm', 'peso_g']);

    expect((await tick()).numista_fichas).toBe(0);   // já tem ficha: não pergunta de novo
    expect(pedidos).toHaveLength(2);
  });
});
