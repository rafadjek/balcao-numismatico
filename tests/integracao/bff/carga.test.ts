import crypto from 'node:crypto';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, montarAmbiente, novoIp, type Ambiente, type Bff } from './ambiente.ts';

/**
 * A07: 5 mil anúncios fictícios no banco local; p95 da busca abaixo de 1 s medido (1) por EXPLAIN (ANALYZE, BUFFERS) das consultas da lista,
 * (2) pela RPC no banco e (3) por HTTP no BFF. Os números ficam em D:\Temp\balcao-l3b1b\carga.txt. Dados 100% fictícios, só neste banco de teste.
 */
let a: Ambiente; let bff: Bff;
const N = 5000; const DONOS = 40; const REPS = 120;
const pct = (v: number[], p: number): number => [...v].sort((x, y) => x - y)[Math.min(v.length - 1, Math.ceil(v.length * p) - 1)] as number;
const linhas: string[] = [];
const nota = (s: string): void => { linhas.push(s); };

beforeAll(async () => {
  a = await montarAmbiente();
  bff = await a.criarBff();
  const ufs = ['SP', 'RJ', 'MG', 'RS', 'PR', 'BA', 'SC', 'GO'];
  await a.adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado)
    SELECT gen_random_uuid(), md5(i::text) || md5(i::text || 'x'), 'Vendedor Ficticio ' || i, ($1::text[])[1 + i % 8], 'ativa' FROM generate_series(1, $2::int) i`, [ufs, DONOS]);
  await a.adm.query(`
    WITH donos AS (SELECT array_agg(id ORDER BY id) AS ids FROM balcao.conta),
    palavras AS (SELECT ARRAY['Réis','Cruzeiros','Cruzado','Pataca','Tostão','Vintém','Mil-réis','Centavos','Franco','Dólar','Peseta','Lira'] AS p, ARRAY['Prata','Bronze','Cuproníquel','Ouro','Papel','Níquel'] AS m,
                 ARRAY['Brasil','Portugal','Argentina','Itália','França','Espanha'] AS pa, ARRAY['Império','República','Brasil Colônia','Plano Real','Mundial'] AS pe)
    INSERT INTO balcao.anuncio (dono_id, estado, tipo, categoria, titulo, descricao, preco_centavos, aprovado_em)
    SELECT d.ids[1 + i % ${DONOS}], 'ativo', (ARRAY['moeda','cedula','selo','medalha','outro'])[1 + i % 5], 'peca_avulsa',
           'Moeda de ' || (1 + i % 900) || ' ' || p.p[1 + i % 12] || ' ' || p.pa[1 + i % 6] || ' lote ' || i,
           'Peça ficticia numero ' || i || ' em bom estado, ' || p.m[1 + i % 6] || ' e catalogada.', CASE WHEN i % 11 = 0 THEN NULL ELSE 500 + (i * 37) % 900000 END,
           now() - (i * interval '1 minute')
      FROM generate_series(1, ${N}) i, donos d, palavras p`);
  await a.adm.query(`
    INSERT INTO balcao.item (anuncio_id, ordem, pais, periodo, denominacao, ano, material, conservacao)
    SELECT x.id, 1, (ARRAY['Brasil','Portugal','Argentina','Itália','França','Espanha'])[1 + x.n % 6], (ARRAY['Império','República','Brasil Colônia','Plano Real','Mundial'])[1 + x.n % 5],
           (1 + x.n % 900) || ' unidades', 1800 + x.n % 220, (ARRAY['Prata','Bronze','Cuproníquel','Ouro','Papel','Níquel'])[1 + x.n % 6], (ARRAY['FDC','SOB','MBC','BC','R'])[1 + x.n % 5]
      FROM (SELECT id, row_number() OVER (ORDER BY numero) AS n FROM balcao.anuncio) x`);
  await a.adm.query(`
    INSERT INTO balcao.foto (dono_id, anuncio_id, estado, papel, ordem, alt, bytes, largura, altura, sha256)
    SELECT dono_id, id, 'vinculada', 'anverso', 0, 'Anverso', 1000, 800, 600, md5(id::text) || md5(id::text || 'f') FROM balcao.anuncio`);
  await a.adm.query('ANALYZE');
}, 300_000);
afterAll(async () => {
  fs.mkdirSync('D:/Temp/balcao-l3b1b', { recursive: true });
  fs.writeFileSync('D:/Temp/balcao-l3b1b/carga.txt', linhas.join('\n') + '\n');
  await a?.encerrar();
});

const PRIMEIRA = `SELECT a.id, a.numero, a.dono_id, a.titulo, a.tipo, a.preco_centavos, a.aprovado_em FROM balcao.anuncio a WHERE a.estado = 'ativo'`;
const FIM = ` ORDER BY a.aprovado_em DESC, a.id DESC LIMIT 13`;
const CONSULTAS: Record<string, { sql: string; qs: string; dados: Record<string, unknown> }> = {
  'primeira página': { sql: PRIMEIRA + FIM, qs: '', dados: {} },
  'q=reis (acento e caixa)': { sql: PRIMEIRA + ` AND a.busca @@ websearch_to_tsquery('pg_catalog.portuguese', interno.sem_acento('REIS'))` + FIM, qs: 'q=REIS', dados: { q: 'REIS' } },
  'q=moeda (termo comum)': { sql: PRIMEIRA + ` AND a.busca @@ websearch_to_tsquery('pg_catalog.portuguese', interno.sem_acento('moeda'))` + FIM, qs: 'q=moeda', dados: { q: 'moeda' } },
  'q=prata portugal imperio': { sql: PRIMEIRA + ` AND a.busca @@ websearch_to_tsquery('pg_catalog.portuguese', interno.sem_acento('prata portugal imperio'))` + FIM, qs: 'q=prata+portugal+imperio', dados: { q: 'prata portugal imperio' } },
  'filtros país+material+conservação': { sql: PRIMEIRA + ` AND EXISTS (SELECT 1 FROM balcao.item i WHERE i.anuncio_id = a.id AND interno.sem_acento(i.pais) = 'italia' AND interno.sem_acento(i.material) = 'ouro' AND i.conservacao = 'MBC')` + FIM, qs: 'pais=Itália&material=Ouro&conservacao=MBC', dados: { pais: 'Itália', material: 'Ouro', conservacao: 'MBC' } },
  'UF + preço + tipo': { sql: PRIMEIRA + ` AND interno.conta_uf(a.dono_id) = 'RS' AND a.preco_centavos BETWEEN 1000 AND 500000 AND a.tipo = 'moeda'` + FIM, qs: 'uf=RS&preco_min=1000&preco_max=500000&tipo=moeda', dados: { uf: 'RS', preco_min: 1000, preco_max: 500000, tipo: 'moeda' } },
  'filtro raro (UF + conservação + período)': { sql: PRIMEIRA + ` AND interno.conta_uf(a.dono_id) = 'GO' AND EXISTS (SELECT 1 FROM balcao.item i WHERE i.anuncio_id = a.id AND i.conservacao = 'R' AND interno.sem_acento(i.periodo) = 'mundial')` + FIM, qs: 'uf=GO&conservacao=R&periodo=Mundial', dados: { uf: 'GO', conservacao: 'R', periodo: 'Mundial' } },
  '#NUM exato': { sql: PRIMEIRA + ` AND a.numero = 3000` + FIM, qs: 'q=%23NUM-3000', dados: { q: '#NUM-3000' } },
  'sem resultado (termo que não existe)': { sql: PRIMEIRA + ` AND a.busca @@ websearch_to_tsquery('pg_catalog.portuguese', interno.sem_acento('zzzzxx'))` + FIM, qs: 'q=zzzzxx', dados: { q: 'zzzzxx' } }
};

describe('carga de 5 mil anúncios (A07)', () => {
  it('banco com 5 mil anúncios ativos, itens, fotos e busca montada pelos gatilhos', async () => {
    const r = (await a.q<{ n: string; b: string }>(`SELECT count(*) AS n, count(busca) AS b FROM balcao.anuncio WHERE estado = 'ativo'`))[0]!;
    expect([Number(r.n), Number(r.b)]).toEqual([N, N]);
    nota(`Banco: ${N} anúncios ativos, ${N} itens, ${N} fotos, ${DONOS} vendedores. Tamanho do GIN da busca: ${(await a.q<{ s: string }>(`SELECT pg_size_pretty(pg_relation_size('balcao.anuncio_busca_gin')) AS s`))[0]?.s}.`);
    nota('Máquina: PC de desenvolvimento, PostgreSQL embutido 17 local (sem rede), BFF em Node local. Não representa o Supabase gratuito.');
  });

  it('EXPLAIN (ANALYZE, BUFFERS) como balcao_leitura (com RLS): tempo de execução de cada consulta, p95 em várias repetições', async () => {
    for (const [nome, c] of Object.entries(CONSULTAS)) {
      const tempos: number[] = [];
      for (let i = 0; i < 40; i++) {
        await a.adm.query('BEGIN');
        try {
          await a.adm.query('SET LOCAL ROLE balcao_leitura');
          const r = await a.adm.query<{ 'QUERY PLAN': Array<{ 'Execution Time': number }> }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${c.sql}`);
          tempos.push(r.rows[0]!['QUERY PLAN'][0]!['Execution Time']);
        } finally { await a.adm.query('ROLLBACK'); }
      }
      nota(`EXPLAIN ${nome}: p50 ${pct(tempos, 0.5).toFixed(1)} ms, p95 ${pct(tempos, 0.95).toFixed(1)} ms, máx ${Math.max(...tempos).toFixed(1)} ms`);
      expect(pct(tempos, 0.95), nome).toBeLessThan(1000);
    }
    await a.adm.query('BEGIN');
    await a.adm.query('SET LOCAL ROLE balcao_leitura');
    const plano = (await a.adm.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS) ${CONSULTAS['q=reis (acento e caixa)']!.sql}`)).rows.map((r) => r['QUERY PLAN']).join('\n');
    await a.adm.query('ROLLBACK');
    nota('Plano de q=reis:\n' + plano);
    expect(plano).toMatch(/anuncio_busca_gin|Bitmap|Index Scan|Seq Scan/);
  });

  it('RPC no banco (funções reais, uma conexão por vez e 8 em paralelo) e HTTP no BFF: p95 abaixo de 1 s', async () => {
    const banco = a.bancoNovo();
    for (const [nome, c] of Object.entries(CONSULTAS)) {
      const rpc: number[] = []; const web: number[] = [];
      for (let i = 0; i < 10; i++) { await banco.chamar('anuncios_publicos', null, { req_id: `carga-aquecer-${i}-${crypto.randomUUID()}` }, c.dados); await http(bff.url, 'GET', `/api/anuncios?${c.qs}`, { ip: novoIp() }); }
      for (let i = 0; i < REPS; i++) {
        const t0 = performance.now();
        const r = await banco.chamar('anuncios_publicos', null, { req_id: `carga-${i}-${crypto.randomUUID()}` }, c.dados);
        rpc.push(performance.now() - t0);
        expect(r.status, nome).toBe(200);
      }
      const lote = async (): Promise<void> => {
        for (let i = 0; i < REPS / 8; i++) {
          const t0 = performance.now();
          const r = await http(bff.url, 'GET', `/api/anuncios?${c.qs}`, { ip: novoIp() });
          web.push(performance.now() - t0);
          expect(r.status, `${nome}: ${r.texto.slice(0, 120)}`).toBe(200);
        }
      };
      await Promise.all(Array.from({ length: 8 }, lote));
      nota(`RPC ${nome}: p50 ${pct(rpc, 0.5).toFixed(1)} ms, p95 ${pct(rpc, 0.95).toFixed(1)} ms | HTTP (8 em paralelo, ${web.length} chamadas): p50 ${pct(web, 0.5).toFixed(1)} ms, p95 ${pct(web, 0.95).toFixed(1)} ms`);
      expect(pct(rpc, 0.95), `RPC ${nome}`).toBeLessThan(1000);
      expect(pct(web, 0.95), `HTTP ${nome}`).toBeLessThan(1000);
    }
  }, 180_000); // teste de MEDIÇÃO (8 consultas × 120 chamadas): leva ~50–60 s com o PC ocupado; o critério A07 (p95 < 1 s) não muda (CTO, 02/12/2026)

  it('paginação funda por cursor (200 páginas de 24) mantém o tempo e passa por todos os anúncios sem repetir', async () => {
    const banco = a.bancoNovo();
    const vistos = new Set<string>(); const tempos: number[] = []; let cur: string | undefined;
    for (let p = 0; p < 210; p++) {
      const t0 = performance.now();
      const r = await banco.chamar('anuncios_publicos', null, { req_id: `pag-${p}-${crypto.randomUUID()}` }, { limite: 24, ...(cur ? { cursor: cur } : {}) });
      tempos.push(performance.now() - t0);
      for (const it of r.corpo.itens as Array<{ codigo: string }>) { expect(vistos.has(it.codigo)).toBe(false); vistos.add(it.codigo); }
      cur = (r.corpo.proximo_cursor as string | null) ?? undefined;
      if (!cur) break;
    }
    expect(vistos.size).toBe(N);
    nota(`Cursor: ${vistos.size} anúncios em ${tempos.length} páginas de 24; p95 por página ${pct(tempos, 0.95).toFixed(1)} ms (última páginas incluídas).`);
    expect(pct(tempos, 0.95)).toBeLessThan(1000);
  });
});
