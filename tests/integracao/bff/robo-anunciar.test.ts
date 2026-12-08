import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assinarChamada } from '../../../apps/agendador/src/assinatura.ts';
import { ORIGEM, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/**
 * Opção 6 do robô ("anunciar uma peça") pela API real: a VM manda texto em /api/interno/robo/mensagem e foto em
 * /api/interno/robo/foto (assinadas); as respostas saem pela fila (reservar/resultado), como no WhatsApp.
 * As fotos passam pelo processador simulado (o mesmo caminho do POST /api/fotos) e o anúncio é criado pelas RPCs do site.
 */
let a: Ambiente; let A: Bff;
const ROBO_HMAC = 'chave-de-teste-robo-0123456789abcdef0123456789';
const ROBO_NUMERO = '5561999990000';
let seq = 0;
const JPEG = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`robo-${++seq}-${crypto.randomUUID()}`)]);
interface Pessoa { id: string; cookie: string; csrf: string }
const pessoa = async (nome: string): Promise<Pessoa> => {
  const c = await criarConta(a, A, nome);
  const e = await entrar(A, c.email, c.senha);
  return { id: c.id, cookie: e.cookie, csrf: e.csrf };
};
const h = (metodo: string, caminho: string, p: Pessoa, corpo?: unknown): Promise<Resp> =>
  http(A.url, metodo, caminho, { cookie: p.cookie, csrf: p.csrf, ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}) });

async function vm(caminho: string, corpo: unknown, chave = ROBO_HMAC): Promise<Resp> {
  const txt = JSON.stringify(corpo);
  const cab = await assinarChamada({ chave, metodo: 'POST', caminho, corpo: txt, agora: Date.now() });
  const r = await fetch(`${A.url}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json', ...cab }, body: txt });
  const texto = await r.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(texto) as Record<string, unknown>; } catch { /* sem corpo */ }
  return { status: r.status, headers: r.headers, texto, json } as Resp;
}
const id = (): string => `m-${crypto.randomUUID()}`;
const mandar = (de: string, texto: string, midia?: string): Promise<Resp> => vm('/api/interno/robo/mensagem', { mensagem_id: id(), de, texto, ...(midia ? { midia } : {}) });
const foto = (de: string, img: Buffer = JPEG(), tipo = 'image/jpeg'): Promise<Resp> => vm('/api/interno/robo/foto', { mensagem_id: id(), de, tipo, imagem_b64: img.toString('base64') });

/** Opções (enquete) da última resposta entregue a cada número. */
const opcoesDe = new Map<string, string[] | undefined>();
/** Respostas que saíram para o número `de`, marcando como enviadas (o espaço entre envios é zerado no teste). */
async function saida(de: string): Promise<string[]> {
  const textos: string[] = [];
  for (let i = 0; i < 20; i++) {
    await a.adm.query(`UPDATE balcao.wa_envio SET enviado_em = enviado_em - interval '1 hour' WHERE estado = 'enviado'`);
    const r = await vm('/api/interno/robo/reservar', { executor: 'vm-teste' });
    expect(r.status, r.texto).toBe(200);
    const job = r.json.job as { id: number; para: string; texto: string; opcoes?: string[] } | null;
    if (!job) break;
    if (job.para === de) { textos.push(job.texto); opcoesDe.set(de, job.opcoes); }
    expect((await vm('/api/interno/robo/resultado', { id: job.id, executor: 'vm-teste', resultado: 'enviado' })).status).toBe(200);
  }
  return textos;
}
/** Manda e devolve a última resposta. */
async function diz(de: string, texto: string, midia?: string): Promise<string> {
  const r = await mandar(de, texto, midia);
  expect(r.status, r.texto).toBe(200);
  return (await saida(de)).join('\n---\n');
}
async function mandaFoto(de: string, img?: Buffer, tipo?: string): Promise<string> {
  const r = await foto(de, img, tipo);
  expect(r.status, `${r.texto} ${JSON.stringify(A.log.filter((x) => x.evento === 'erro_interno').slice(-3))}`).toBe(200);
  return (await saida(de)).join('\n---\n');
}
async function canalPronto(): Promise<void> {
  await a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado, chip_confirmado_em) VALUES ('whatsapp', true, 'ok', now())
    ON CONFLICT (nome) DO UPDATE SET ligado = true, estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL, chip_confirmado_em = now()`);
  await a.adm.query(`UPDATE balcao.wa_conexao SET estado = 'conectado', qr = NULL, qr_expira_em = NULL`);
}
/** Conta nova com o número ligado pelo código do site. */
async function vinculado(nome: string, de: string): Promise<Pessoa> {
  const p = await pessoa(nome);
  await canalPronto();
  const cod = await h('POST', '/api/conta/whatsapp/codigo', p, {});
  expect(cod.status, cod.texto).toBe(200);
  expect(await diz(de, `VINCULAR ${cod.json.codigo}`)).toContain('está ligado à sua conta');
  return p;
}
const fotosDa = async (conta: string): Promise<Array<{ estado: string; anuncio_id: string | null; papel: string | null }>> =>
  (await a.adm.query(`SELECT estado, anuncio_id, papel FROM balcao.foto WHERE dono_id = $1 ORDER BY ordem NULLS LAST, criada_em`, [conta])).rows;
const anunciosDa = async (conta: string): Promise<Array<Record<string, unknown>>> =>
  (await a.adm.query(`SELECT a.id, a.numero::int AS numero, a.estado, a.origem, a.titulo, a.preco_centavos::int AS preco_centavos, a.descricao, interno.campos_dominio(a.id) AS campos_dominio FROM balcao.anuncio a WHERE a.dono_id = $1`, [conta])).rows;

beforeAll(async () => {
  a = await montarAmbiente();
  A = await a.criarBff({ env: { ROBO_HMAC, WHATSAPP_ROBO_NUMERO: ROBO_NUMERO } });
}, 300_000);
afterAll(async () => { await a?.encerrar(); });

describe('Robô: anunciar uma peça pelo WhatsApp (opções por enquete, 07/12/2026)', () => {
  it('fluxo completo: Anunciar → fotos de uma vez (resumo único) → Continuar → título → preço → Pular → Publicar = anúncio ativo; Voltar em cada etapa', async () => {
    const de = '5562988881111';
    const p = await vinculado('Vendedor Robo', de);
    expect(await diz(de, 'menu')).toContain('O que você quer fazer?');
    expect(opcoesDe.get(de)).toEqual(['Anunciar uma peça', 'Buscar peças', 'Meus anúncios', 'Meus alertas', 'Catálogo do dia']);
    expect(await diz(de, 'Quero vender também')).toContain('*todas de uma vez*');   // já ligado: vai direto para o anúncio
    expect(await diz(de, 'Cancelar anúncio')).toContain('cancelei');
    expect(await diz(de, 'Anunciar uma peça')).toContain('*todas de uma vez*');
    expect(await diz(de, 'Continuar')).toContain('Preciso de pelo menos 2 fotos');
    // Cada foto do lote é guardada em silêncio; o resumo sai uma vez, no fim do lote.
    expect(await mandaFoto(de)).toBe('');
    expect(await mandaFoto(de)).toBe('');
    expect(await diz(de, '', 'fotos_fim')).toContain('Recebi 2 fotos');
    expect(opcoesDe.get(de)).toEqual(['Continuar', 'Refazer as fotos', 'Cancelar anúncio']);
    expect(await diz(de, 'Continuar')).toContain('Escreva o *título*');   // a conta não aceitou a IA: pede o título
    expect(opcoesDe.get(de)).toEqual(['Voltar', 'Cancelar anúncio']);
    expect(await diz(de, 'Voltar')).toContain('Recebi 2 fotos');
    expect(await diz(de, 'Continuar')).toContain('Escreva o *título*');
    expect(await diz(de, 'Fale comigo 61 99999-0000')).toContain('não pode ter telefone');
    expect(await diz(de, 'Moeda 960 Reis 1868 Imperio')).toContain('Qual é o *preço*?');
    expect(opcoesDe.get(de)).toEqual(['A combinar', 'Voltar', 'Cancelar anúncio']);
    expect(await diz(de, 'caro')).toContain('Não entendi o preço');
    expect(await diz(de, 'Voltar')).toContain('O título está assim');
    expect(await diz(de, 'Usar este título')).toContain('Qual é o *preço*?');
    expect(await diz(de, '35,90')).toContain('*descrição*');
    const resumo = await diz(de, 'Pular');
    expect(resumo).toContain('Confira o anúncio');
    expect(resumo).toContain('*Preço:* R$ 35,90');
    expect(resumo).toContain('*Fotos:* 2');
    expect(resumo).not.toContain('⟦');
    expect(opcoesDe.get(de)).toEqual(['Publicar', 'Voltar', 'Cancelar anúncio']);
    const fim = await diz(de, 'Publicar');
    const lista = await anunciosDa(p.id);
    expect(lista).toHaveLength(1);
    const an = lista[0]!;
    // 0440: moeda sem país e sem denominação vai direto para a vitrine (o tipo saiu do título).
    expect(an).toMatchObject({ estado: 'ativo', origem: 'robo', titulo: 'Moeda 960 Reis 1868 Imperio', preco_centavos: 3590 });
    expect((await a.adm.query(`SELECT tipo FROM balcao.anuncio WHERE id = $1`, [an.id])).rows[0].tipo).toBe('moeda');
    expect(String(an.descricao)).toContain('Anúncio feito pelo WhatsApp');
    expect(fim).toContain(`${ORIGEM}/anuncio/NUM-${an.numero}`);
    const fotos = await fotosDa(p.id);
    expect(fotos.map((f) => [f.estado, f.anuncio_id, f.papel])).toEqual([['vinculada', an.id, 'anverso'], ['vinculada', an.id, 'reverso']]);
    // A sessão curta do robô foi fechada no fim de cada pedido; a conversa voltou ao menu.
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.wa_robo_sessao`)).rows[0].n)).toBe(0);
    expect(await diz(de, 'oi')).toContain('O que você quer fazer?');
    expect((await http(A.url, 'GET', `/api/anuncios/NUM-${an.numero}`, { ip: novoIp() })).status).toBe(200);
  });

  it('Cancelar apaga as fotos, volta ao menu e NÃO é SAIR; Refazer as fotos recomeça; foto que falha entra no resumo; outras mídias recebem resposta educada', async () => {
    const de = '5562988882222';
    const p = await vinculado('Vendedor Desiste', de);
    expect(await mandaFoto(de)).toContain('escolha *Anunciar uma peça*');
    expect(await diz(de, '', 'audio')).toContain('Por aqui eu leio texto');
    await diz(de, 'ANUNCIAR');
    expect(await diz(de, '', 'video')).toContain('Mande as fotos da peça');
    expect(await diz(de, '', 'imagem_grande')).toBe('');
    expect(await mandaFoto(de, Buffer.from('<html>nao e foto</html>'))).toBe('');
    expect(await mandaFoto(de)).toBe('');
    expect(await mandaFoto(de)).toBe('');
    const resumo = await diz(de, '', 'fotos_fim');
    expect(resumo).toContain('Recebi 2 fotos');
    expect(resumo).toContain('Uma das fotos não chegou');
    // a imagem recusada fica como no site: a linha conta no limite diário (0200) e a limpeza a apaga
    expect((await fotosDa(p.id)).map((f) => f.estado).sort()).toEqual(['privada', 'privada', 'reservada']);
    expect(await diz(de, 'Refazer as fotos')).toContain('*todas de uma vez*');
    expect((await fotosDa(p.id)).map((f) => f.estado).sort()).toEqual(['apagar', 'apagar', 'reservada']);
    await mandaFoto(de); await mandaFoto(de);
    expect(await diz(de, '', 'fotos_fim')).not.toContain('não chegou');
    const cancelou = await diz(de, 'Cancelar');
    expect(cancelou).toContain('cancelei o anúncio e apaguei as fotos');
    expect(cancelou).toContain('O que você quer fazer?');
    expect((await fotosDa(p.id)).map((f) => f.estado).sort()).toEqual(['apagar', 'apagar', 'apagar', 'apagar', 'reservada']);
    expect(await anunciosDa(p.id)).toEqual([]);
    const contato = (await a.adm.query(`SELECT sair_em, conta_id FROM balcao.wa_contato WHERE conta_id = $1`, [p.id])).rows[0];
    expect(contato).toMatchObject({ sair_em: null, conta_id: p.id });
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.wa_robo_sessao`)).rows[0].n)).toBe(0);
    // Fim de lote fora do anúncio não responde nada nem cancela o que está na fila.
    expect(await diz(de, '', 'fotos_fim')).toBe('');
  });

  it('cédula pelo título, A combinar, descrição escrita, sem réplica e Voltar no resumo: publica com os dados certos', async () => {
    const de = '5562988883333';
    const p = await vinculado('Vendedor Cedula', de);
    await diz(de, '6');
    await mandaFoto(de); await mandaFoto(de);
    await diz(de, '', 'fotos_fim');
    await diz(de, 'Continuar');
    await diz(de, 'Cedula 1 Cruzeiro 1944');
    await diz(de, 'A combinar');
    expect(await diz(de, 'curta')).toContain('de 10 a 500 letras');
    const resumo = await diz(de, 'Nota guardada em album desde 1980, bom estado');
    expect(resumo).toContain('*Preço:* A combinar');
    expect(resumo).not.toContain('Réplica');   // sem pergunta de réplica (pedido do Rafael, 07/12/2026)
    expect(await diz(de, 'Voltar')).toContain('*descrição*');
    await diz(de, 'Nota guardada em album desde 1980, ótimo estado');
    await diz(de, 'Publicar');
    const lista = await anunciosDa(p.id);
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ estado: 'ativo', origem: 'robo', titulo: 'Cedula 1 Cruzeiro 1944', preco_centavos: null, descricao: 'Nota guardada em album desde 1980, ótimo estado' });
    const r = (await a.adm.query(`SELECT tipo, replica FROM balcao.anuncio WHERE id = $1`, [lista[0]!.id])).rows[0];
    expect(r).toMatchObject({ tipo: 'cedula', replica: false });
  });

  it('espaço a 95%: foto do robô é recusada sem gravar nada e o resumo do lote avisa uma vez que o espaço está cheio (foto que falha depois não troca o aviso)', async () => {
    const de = '5562988883333';
    const p = await vinculado('Vendedor Espaco Cheio', de);
    await diz(de, 'ANUNCIAR');
    const antes = await a.adm.query(`SELECT recurso, usado, reservado, teto, medido_em, fonte FROM balcao.cota WHERE recurso IN ('banco','arquivos')`);
    try {
      await a.adm.query(`UPDATE balcao.cota SET usado = CASE WHEN recurso = 'arquivos' THEN 96 ELSE 0 END, reservado = 0, teto = 100, medido_em = now(), fonte = 'teste' WHERE recurso IN ('banco','arquivos')`);
      expect(await mandaFoto(de)).toBe('');
      expect(await mandaFoto(de)).toBe('');
      expect(await diz(de, '', 'imagem_falhou')).toBe('');
      const resumo = await diz(de, '', 'fotos_fim');
      expect(resumo).toContain('espaço para fotos do Balcão está cheio');
      expect(resumo).not.toContain('não chegou');
      expect(await fotosDa(p.id)).toEqual([]);
    } finally {
      for (const c of antes.rows) await a.adm.query(`UPDATE balcao.cota SET usado = $2, reservado = $3, teto = $4, medido_em = $5, fonte = $6 WHERE recurso = $1`, [c.recurso, c.usado, c.reservado, c.teto, c.medido_em, c.fonte]);
    }
    expect(await diz(de, 'Cancelar')).toContain('cancelei o anúncio');
  });

  it('número sem vínculo não anuncia; rota da foto exige a assinatura do robô e recusa corpo fora do contrato', async () => {
    await canalPronto();
    const de = '5562988884444';
    expect(await diz(de, 'oi')).toContain('Balcão Numismático');
    expect(await diz(de, '6')).toContain('ainda não está ligado a uma conta');
    expect(await diz(de, 'Quero vender também')).toContain('Para vender pelo WhatsApp, ligue este número');
    expect(await mandaFoto(de)).toContain('escolha *Anunciar uma peça*');
    expect((await vm('/api/interno/robo/foto', { mensagem_id: id(), de, tipo: 'image/jpeg', imagem_b64: JPEG().toString('base64') }, 'outra-chave-0123456789abcdef0123456789abcdef')).status).toBe(401);
    expect((await vm('/api/interno/robo/foto', { mensagem_id: id(), de, tipo: 'image/gif', imagem_b64: JPEG().toString('base64') })).status).toBe(400);
    expect((await vm('/api/interno/robo/foto', { mensagem_id: id(), de, tipo: 'image/jpeg', imagem_b64: 'não é base64' })).status).toBe(400);
    expect((await vm('/api/interno/robo/mensagem', { mensagem_id: id(), de, texto: '', midia: 'executavel' })).status).toBe(400);
    // Navegador (com Origin) não chega na rota interna.
    const nav = await fetch(`${A.url}/api/interno/robo/foto`, { method: 'POST', headers: { origin: ORIGEM, 'content-type': 'application/json', 'x-ip-teste': novoIp() }, body: '{}' });
    expect(nav.status).toBeGreaterThanOrEqual(400);
  });
});
