import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assinarChamada } from '../../../apps/agendador/src/assinatura.ts';
import { IA_CONSENTIMENTO_VERSAO, INSTRUCAO_IA_ANUNCIO_TEXTO } from '@balcao/shared/dominio';
import { criarIaGemini } from '../../../apps/bff/src/ia-gemini.ts';
import * as iaSim from '../../simuladores/ia/servidor.ts';
import { ORIGEM, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/**
 * Opção 6 do robô ("anunciar uma peça") pela API real: a VM manda texto em /api/interno/robo/mensagem e foto em
 * /api/interno/robo/foto (assinadas); as respostas saem pela fila (reservar/resultado), como no WhatsApp.
 * As fotos passam pelo processador simulado (o mesmo caminho do POST /api/fotos) e o anúncio é criado pelas RPCs do site.
 */
let a: Ambiente; let A: Bff;
/** O mesmo robô com a IA ligada (simulador do Gemini): 0500, todas as fotos e o texto do anúncio. */
let B: Bff; let sim: Awaited<ReturnType<typeof iaSim.iniciarSimulador>>;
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

async function vm(caminho: string, corpo: unknown, chave = ROBO_HMAC, bff: Bff = A): Promise<Resp> {
  const txt = JSON.stringify(corpo);
  const cab = await assinarChamada({ chave, metodo: 'POST', caminho, corpo: txt, agora: Date.now() });
  const r = await fetch(`${bff.url}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json', ...cab }, body: txt });
  const texto = await r.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(texto) as Record<string, unknown>; } catch { /* sem corpo */ }
  return { status: r.status, headers: r.headers, texto, json } as Resp;
}
const id = (): string => `m-${crypto.randomUUID()}`;
const mandar = (de: string, texto: string, midia?: string, bff: Bff = A): Promise<Resp> => vm('/api/interno/robo/mensagem', { mensagem_id: id(), de, texto, ...(midia ? { midia } : {}) }, ROBO_HMAC, bff);
const foto = (de: string, img: Buffer = JPEG(), tipo = 'image/jpeg', bff: Bff = A): Promise<Resp> => vm('/api/interno/robo/foto', { mensagem_id: id(), de, tipo, imagem_b64: img.toString('base64') }, ROBO_HMAC, bff);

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
async function diz(de: string, texto: string, midia?: string, bff: Bff = A): Promise<string> {
  const r = await mandar(de, texto, midia, bff);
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
  sim = await iaSim.iniciarSimulador();
  B = await a.criarBff({ env: { ROBO_HMAC, WHATSAPP_ROBO_NUMERO: ROBO_NUMERO }, ia: criarIaGemini({ chave: 'chave-de-teste-gemini', modelos: ['gemini-flash-lite-latest'], base: sim.url }) });
}, 300_000);
afterAll(async () => { await sim?.encerrar(); await a?.encerrar(); });

describe('Robô: anunciar uma peça pelo WhatsApp (opções por enquete, 07/12/2026)', () => {
  it('fluxo completo: Anunciar → fotos de uma vez ("aguarde" na 1ª) → texto do anúncio → preço → resumo → Publicar = anúncio ativo; Mudar volta ao texto', async () => {
    const de = '5562988881111';
    const p = await vinculado('Vendedor Robo', de);
    expect(await diz(de, 'menu')).toContain('O que você quer fazer?');
    expect(opcoesDe.get(de)).toEqual(['Anunciar uma peça', 'Buscar peças', 'Meus anúncios', 'Meus alertas', 'Catálogo do dia']);
    expect(await diz(de, 'Quero vender também')).toContain('*todas de uma vez*');   // já ligado: vai direto para o anúncio
    expect(await diz(de, 'Cancelar anúncio')).toContain('cancelei');
    expect(await diz(de, 'Anunciar uma peça')).toContain('*todas de uma vez*');
    expect(await diz(de, 'Continuar')).toContain('pelo menos uma foto');
    // A 1ª foto do lote leva o "aguarde"; as outras são guardadas em silêncio; o anúncio sai no fim do lote, sem Continuar.
    // Sem ler a fila entre as fotos: a resposta do fim do lote NÃO cancela o "aguarde" que ainda não saiu (0500, manter).
    expect((await foto(de)).status).toBe(200);
    expect((await foto(de)).status).toBe(200);
    const fim = await diz(de, '', 'fotos_fim');
    expect(fim).toContain('Aguarde um instante, estou processando as fotos');
    expect(fim).toContain('Escreva o *texto do anúncio*');   // a conta não aceitou a IA: a pessoa escreve
    expect(fim.indexOf('Aguarde')).toBeLessThan(fim.indexOf('texto do anúncio'));
    expect(opcoesDe.get(de)).toEqual(['Refazer as fotos', 'Cancelar anúncio']);
    expect(await diz(de, '35')).toContain('Primeiro o texto');
    expect(await diz(de, 'Moeda antiga, fale comigo 61 99999-0000')).toContain('não pode ter telefone');
    expect(await diz(de, 'Moeda 960 Reis 1868 Imperio\nBom estado geral, prata')).toContain('Mande o *valor*');
    expect(opcoesDe.get(de)).toEqual(['A combinar', 'Refazer as fotos', 'Cancelar anúncio']);
    expect(await diz(de, 'caro')).toContain('Não entendi o valor');
    let resumo = await diz(de, '35,90');
    expect(resumo).toContain('Tudo pronto para publicar');
    expect(resumo).not.toContain('Moeda 960 Reis 1868');   // o resumo não repete o texto
    expect(resumo).toContain('*Valor:* R$ 35,90');
    expect(resumo).toContain('*Fotos:* 2');
    expect(resumo).not.toMatch(/⟦|título/i);
    expect(opcoesDe.get(de)).toEqual(['Publicar', 'Mudar texto ou preço', 'Cancelar anúncio']);
    expect(await diz(de, 'Mudar texto ou preço')).toContain('Valor agora: *R$ 35,90*');
    resumo = await diz(de, '40');
    expect(resumo).toContain('*Valor:* R$ 40,00');
    const pronto = await diz(de, 'Publicar');
    const lista = await anunciosDa(p.id);
    expect(lista).toHaveLength(1);
    const an = lista[0]!;
    // 0440: moeda sem país e sem denominação vai direto para a vitrine (o tipo saiu do título = 1ª linha do texto).
    expect(an).toMatchObject({ estado: 'ativo', origem: 'robo', titulo: 'Moeda 960 Reis 1868 Imperio', preco_centavos: 4000, descricao: 'Moeda 960 Reis 1868 Imperio\nBom estado geral, prata' });
    expect((await a.adm.query(`SELECT tipo FROM balcao.anuncio WHERE id = $1`, [an.id])).rows[0].tipo).toBe('moeda');
    expect(pronto).toContain(`${ORIGEM}/anuncio/NUM-${an.numero}`);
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
    expect(await diz(de, '', 'fotos_inicio')).toBe('');   // fora do anúncio: o começo do lote não diz nada (a foto responde)
    expect(await mandaFoto(de)).toContain('escolha *Anunciar uma peça*');
    expect(await diz(de, '', 'audio')).toContain('Por aqui eu leio texto');
    await diz(de, 'ANUNCIAR');
    expect(await diz(de, '', 'video')).toContain('Mande as fotos da peça');
    expect(await diz(de, '', 'imagem_grande')).toContain('Aguarde um instante');   // 1º item do lote, mesmo que falhe
    expect(await mandaFoto(de, Buffer.from('<html>nao e foto</html>'))).toBe('');
    expect(await mandaFoto(de)).toBe('');
    expect(await mandaFoto(de)).toBe('');
    const resumo = await diz(de, '', 'fotos_fim');
    expect(resumo).toContain('Uma das fotos não chegou');
    expect(resumo).toContain('Escreva o *texto do anúncio*');
    // a imagem recusada fica como no site: a linha conta no limite diário (0200) e a limpeza a apaga
    expect((await fotosDa(p.id)).map((f) => f.estado).sort()).toEqual(['privada', 'privada', 'reservada']);
    expect(await diz(de, 'Refazer as fotos')).toContain('*todas de uma vez*');
    expect((await fotosDa(p.id)).map((f) => f.estado).sort()).toEqual(['apagar', 'apagar', 'reservada']);
    expect(await mandaFoto(de)).toContain('Aguarde');   // lote novo: "aguarde" de novo
    expect(await mandaFoto(de)).toBe('');
    expect(await diz(de, '', 'fotos_fim')).not.toContain('não chegou');
    // 08/12/2026: a VM avisa o começo do lote antes de baixar a 1ª foto: o "aguarde" sai já, e as fotos não repetem.
    expect(await diz(de, '', 'fotos_inicio')).toContain('Aguarde um instante');
    expect(await diz(de, '', 'fotos_inicio')).toBe('');   // aviso repetido no mesmo lote: nada
    expect(await mandaFoto(de)).toBe('');
    const cancelou = await diz(de, 'Cancelar');
    expect(cancelou).toContain('cancelei o anúncio e apaguei as fotos');
    expect(cancelou).toContain('O que você quer fazer?');
    expect((await fotosDa(p.id)).map((f) => f.estado).sort()).toEqual(['apagar', 'apagar', 'apagar', 'apagar', 'apagar', 'reservada']);
    expect(await anunciosDa(p.id)).toEqual([]);
    const contato = (await a.adm.query(`SELECT sair_em, conta_id FROM balcao.wa_contato WHERE conta_id = $1`, [p.id])).rows[0];
    expect(contato).toMatchObject({ sair_em: null, conta_id: p.id });
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.wa_robo_sessao`)).rows[0].n)).toBe(0);
    // Fim de lote fora do anúncio não responde nada nem cancela o que está na fila.
    expect(await diz(de, '', 'fotos_fim')).toBe('');
  });

  it('UMA foto só (0500): cédula, A combinar, texto trocado no resumo; publica ativa com a foto como anverso', async () => {
    const de = '5562988883333';
    const p = await vinculado('Vendedor Cedula', de);
    await diz(de, '6');
    expect(await mandaFoto(de)).toContain('Aguarde');
    await diz(de, '', 'fotos_fim');
    expect(await diz(de, 'curta')).toContain('de 10 a 1000 letras');
    expect(await diz(de, 'Cedula 1 Cruzeiro 1944\nNota guardada em album desde 1980, bom estado')).toContain('Mande o *valor*');
    const resumo = await diz(de, 'A combinar');
    expect(resumo).toContain('*Valor:* A combinar');
    expect(resumo).toContain('*Fotos:* 1');
    expect(resumo).not.toContain('Réplica');   // sem pergunta de réplica (pedido do Rafael, 07/12/2026)
    await diz(de, 'Mudar texto ou preço');
    expect(await diz(de, 'Cedula 1 Cruzeiro 1944\nNota guardada em album desde 1980, ótimo estado')).toContain('Texto trocado');   // preço já dado: direto ao resumo
    await diz(de, 'Publicar');
    const lista = await anunciosDa(p.id);
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ estado: 'ativo', origem: 'robo', titulo: 'Cedula 1 Cruzeiro 1944', preco_centavos: null, descricao: 'Cedula 1 Cruzeiro 1944\nNota guardada em album desde 1980, ótimo estado' });
    const r = (await a.adm.query(`SELECT tipo, replica FROM balcao.anuncio WHERE id = $1`, [lista[0]!.id])).rows[0];
    expect(r).toMatchObject({ tipo: 'cedula', replica: false });
    expect((await fotosDa(p.id)).map((f) => [f.estado, f.papel])).toEqual([['vinculada', 'anverso']]);
  });

  it('com a IA (0500): todas as fotos num pedido só, numeradas; o texto dela vem pronto; publica com os dados e a conferência; o banco guarda texto e variante', async () => {
    const de = '5562988885555';
    const p = await vinculado('Vendedor Com IA', de);
    const r = await http(B.url, 'POST', '/api/conta/consentimentos', { cookie: p.cookie, csrf: p.csrf, ip: novoIp(), corpo: { tipo: 'ia', versao: IA_CONSENTIMENTO_VERSAO, acao: 'aceitou' }, cab: { 'idempotency-key': crypto.randomUUID() } });
    expect(r.status, r.texto).toBe(201);
    await a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado) VALUES ('ia', true, 'ok') ON CONFLICT (nome) DO UPDATE SET ligado = true, estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL`);
    sim.zerar();
    await diz(de, 'Anunciar uma peça', undefined, B);
    for (let i = 0; i < 3; i++) expect((await foto(de, undefined, undefined, B)).status).toBe(200);
    const fim = await diz(de, '', 'fotos_fim', B);
    expect(fim).toContain('Aguarde um instante');
    // texto sozinho numa mensagem (para copiar e editar) e a pergunta do valor na seguinte, sem explicar o que a IA viu
    expect(fim).toContain('\n---\nMoeda 1 Real 1994\nBrasil, Plano Real\nAço inoxidável\nEstado: MBC\n---\nEstá certo? Mande o *valor*');
    expect(fim).not.toMatch(/confira|lote|por baixo/i);
    expect(sim.detalhe().requisicoes).toBe(1);
    const partes = ((sim.detalhe().ultimo as iaSim.PedidoIa).corpo as { contents: Array<{ parts: Array<{ text?: string; inline_data?: unknown }> }> }).contents[0]!.parts;
    expect(partes.filter((x) => x.inline_data)).toHaveLength(3);
    expect(partes.filter((x) => x.text?.startsWith('Foto ')).map((x) => x.text)).toEqual(['Foto 1 de 3:', 'Foto 2 de 3:', 'Foto 3 de 3:']);
    expect(partes.at(-1)?.text).toBe(INSTRUCAO_IA_ANUNCIO_TEXTO);
    const sug = (await a.adm.query(`SELECT sugestao FROM balcao.sugestao_ia WHERE conta_id = $1`, [p.id])).rows;
    expect(sug).toHaveLength(1);
    expect(sug[0].sugestao).toMatchObject({ texto: expect.stringContaining('Moeda 1 Real 1994'), variante: { texto: 'Possível cunho descentralizado' } });
    // Foto a mais depois do texto: a IA lê de novo as 4; se ela falhar na rodada seguinte, o texto e a conferência ficam.
    expect((await foto(de, undefined, undefined, B)).status).toBe(200);
    expect(await diz(de, '', 'fotos_fim', B)).toContain('Moeda 1 Real 1994');
    expect(sim.detalhe().requisicoes).toBe(2);
    sim.cenario('429');
    try {
      expect((await foto(de, undefined, undefined, B)).status).toBe(200);
      const junta = await diz(de, '', 'fotos_fim', B);
      expect(junta).toContain('Juntei as fotos: agora são 5.');
      expect(junta).toContain('Moeda 1 Real 1994\nBrasil, Plano Real');
    } finally { sim.cenario('sucesso'); }
    expect(await diz(de, '50', undefined, B)).toContain('Tudo pronto para publicar');
    await diz(de, 'Publicar', undefined, B);
    const lista = await anunciosDa(p.id);
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ estado: 'ativo', titulo: 'Moeda 1 Real 1994', preco_centavos: 5000, descricao: 'Moeda 1 Real 1994\nBrasil, Plano Real\nAço inoxidável\nEstado: MBC' });
    expect(lista[0]!.campos_dominio).toMatchObject({ pais: 'Brasil', denominacao: '1 Real', ano: 1994 });
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.conferencia_ia WHERE anuncio_id = $1`, [lista[0]!.id])).rows[0].n)).toBe(1);
  });

  it('espaço a 95%: foto do robô é recusada sem gravar nada e o resumo do lote avisa uma vez que o espaço está cheio (foto que falha depois não troca o aviso)', async () => {
    const de = '5562988883333';
    const p = await vinculado('Vendedor Espaco Cheio', de);
    await diz(de, 'ANUNCIAR');
    const antes = await a.adm.query(`SELECT recurso, usado, reservado, teto, medido_em, fonte FROM balcao.cota WHERE recurso IN ('banco','arquivos')`);
    try {
      await a.adm.query(`UPDATE balcao.cota SET usado = CASE WHEN recurso = 'arquivos' THEN 96 ELSE 0 END, reservado = 0, teto = 100, medido_em = now(), fonte = 'teste' WHERE recurso IN ('banco','arquivos')`);
      expect(await mandaFoto(de)).toContain('Aguarde');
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
