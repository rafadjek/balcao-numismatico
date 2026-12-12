import type pg from 'pg';

/** Uma faixa de mercado já calculada (0510). O arquivo é privado e fica fora deste repositório: aqui entra só a faixa derivada. */
export interface LinhaMercado { tipo: string; den: string; ano: number; cons: string; tema: string; baixo: number | null; alto: number | null; prata_g: number; ouro_g: number }

/** Troca a referência inteira (na transação de quem chama). As travas da tabela recusam faixa invertida ou fora do formato. */
export async function carregarMercado(db: pg.Client | pg.ClientBase, linhas: LinhaMercado[]): Promise<number> {
  if (!Array.isArray(linhas) || linhas.length === 0) throw new Error('mercado: arquivo vazio');
  await db.query('DELETE FROM balcao.mercado_ref');
  let n = 0;
  for (let i = 0; i < linhas.length; i += 1000) {
    const r = await db.query(
      `INSERT INTO balcao.mercado_ref (tipo, den, ano, conservacao, tema, baixo_centavos, alto_centavos, prata_g, ouro_g)
       SELECT x.tipo, interno.mercado_den(x.den), x.ano, x.cons, x.tema, x.baixo, x.alto, x.prata_g, x.ouro_g
         FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS x(tipo text, den text, ano integer, cons text, tema text, baixo bigint, alto bigint, prata_g numeric, ouro_g numeric)`,
      [JSON.stringify(linhas.slice(i, i + 1000))]);
    n += r.rowCount ?? 0;
  }
  return n;
}
