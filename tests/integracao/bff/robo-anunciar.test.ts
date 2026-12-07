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

/** Respostas que saíram para o número `de`, marcando como enviadas (o espaço entre envios é zerado no teste). */
async function saida(de: string): Promise<string[]> {
  const textos: string[] = [];
  for (let i = 0; i < 20; i++) {
    await a.adm.query(`UPDATE balcao.wa_envio SET enviado_em = enviado_em - interval '1 hour' WHERE estado = 'enviado'`);
    const r = await vm('/api/interno/robo/reservar', { executor: 'vm-teste' });
    expect(r.status, r.texto).toBe(200);
    const job = r.json.job as { id: number; para: string; texto: string } | null;
    if (!job) break;
    if (job.para === de) textos.push(job.texto);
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

describe('Robô: anunciar uma peça pelo WhatsApp (opção 6)', () => {
  it('fluxo completo: 6 → 2 fotos → PRONTO → tipo, título e campos → preço → PULAR → PUBLICAR = anúncio ativo com 2 fotos e o link público', async () => {
    const de = '5562988881111';
    const p = await vinculado('Vendedor Robo', de);
    expect(await diz(de, 'menu')).toContain('*6* Anunciar uma peça');
    expect(await diz(de, '6')).toContain('Mande de *2 a 8 fotos*');
    expect(await diz(de, 'PRONTO')).toContain('Preciso de pelo menos 2 fotos');
    expect(await mandaFoto(de)).toContain('Foto 1 recebida');
    expect(await mandaFoto(de)).toContain('Foto 2 recebida');
    expect(await diz(de, 'pronto')).toContain('Qual é o tipo da peça?');   // a conta não aceitou a IA: pergunta à mão
    expect(await diz(de, '9')).toContain('Não entendi');
    expect(await diz(de, '1')).toContain('Qual é o título');
    expect(await diz(de, 'Fale comigo 61 99999-0000')).toContain('não pode ter telefone');
    expect(await diz(de, 'Moeda 960 Reis 1868 Imperio')).toContain('País?');
    expect(await diz(de, 'Brasil')).toContain('Denominação?');
    expect(await diz(de, '960 Réis')).toContain('Qual é o preço?');
    expect(await diz(de, 'caro')).toContain('Não entendi o preço');
    expect(await diz(de, '35,90')).toContain('descrição curta');
    const resumo = await diz(de, 'PULAR');
    expect(resumo).toContain('Confira o anúncio');
    expect(resumo).toContain('*Preço:* R$ 35,90');
    expect(resumo).toContain('*Fotos:* 2');
    expect(resumo).toContain('*PUBLICAR*');
    const fim = await diz(de, 'Publicar');
    const lista = await anunciosDa(p.id);
    expect(lista).toHaveLength(1);
    const an = lista[0]!;
    expect(an).toMatchObject({ estado: 'ativo', origem: 'robo', titulo: 'Moeda 960 Reis 1868 Imperio', preco_centavos: 3590 });
    expect(an.campos_dominio).toMatchObject({ pais: 'Brasil', denominacao: '960 Réis' });
    expect(String(an.descricao)).toContain('Anúncio feito pelo WhatsApp');
    expect(fim).toContain(`${ORIGEM}/anuncio/NUM-${an.numero}`);
    const fotos = await fotosDa(p.id);
    expect(fotos.map((f) => [f.estado, f.anuncio_id, f.papel])).toEqual([['vinculada', an.id, 'anverso'], ['vinculada', an.id, 'reverso']]);
    // A sessão curta do robô foi fechada no fim de cada pedido; a conversa voltou ao menu.
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.wa_robo_sessao`)).rows[0].n)).toBe(0);
    expect(await diz(de, 'oi')).toContain('*6* Anunciar uma peça');
    // A página pública existe.
    expect((await http(A.url, 'GET', `/api/anuncios/NUM-${an.numero}`, { ip: novoIp() })).status).toBe(200);
  });

  it('CANCELAR no meio apaga as fotos, volta ao menu e NÃO é SAIR; foto fora da opção 6 e mídia que não é foto recebem resposta educada', async () => {
    const de = '5562988882222';
    const p = await vinculado('Vendedor Desiste', de);
    expect(await mandaFoto(de)).toContain('escolha *6* no menu');
    expect(await diz(de, '', 'audio')).toContain('Por aqui eu leio texto');
    await diz(de, 'ANUNCIAR');
    expect(await diz(de, '', 'video')).toContain('só consigo usar fotos');
    expect(await diz(de, '', 'imagem_grande')).toContain('passou de 8 MB');
    expect(await diz(de, '', 'imagem_falhou')).toContain('Mande de novo');
    expect(await mandaFoto(de, Buffer.from('<html>nao e foto</html>'))).toContain('Não consegui usar essa imagem');
    expect(await mandaFoto(de)).toContain('Foto 1 recebida');
    expect(await mandaFoto(de)).toContain('Foto 2 recebida');
    // a imagem recusada fica como no site: a linha conta no limite diário (0200) e a limpeza a apaga
    expect((await fotosDa(p.id)).map((f) => f.estado).sort()).toEqual(['privada', 'privada', 'reservada']);
    const cancelou = await diz(de, 'Cancelar');
    expect(cancelou).toContain('cancelei o anúncio e apaguei as fotos');
    expect(cancelou).toContain('*6* Anunciar uma peça');
    expect((await fotosDa(p.id)).map((f) => f.estado).sort()).toEqual(['apagar', 'apagar', 'reservada']);
    expect(await anunciosDa(p.id)).toEqual([]);
    const contato = (await a.adm.query(`SELECT sair_em, conta_id FROM balcao.wa_contato WHERE conta_id = $1`, [p.id])).rows[0];
    expect(contato).toMatchObject({ sair_em: null, conta_id: p.id });
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.wa_robo_sessao`)).rows[0].n)).toBe(0);
  });

  it('sem os campos obrigatórios, PUBLICAR guarda como RASCUNHO e manda o link para completar no site', async () => {
    const de = '5562988883333';
    const p = await vinculado('Vendedor Rascunho', de);
    await diz(de, '6');
    await mandaFoto(de); await mandaFoto(de);
    await diz(de, 'PRONTO');
    await diz(de, '2');
    await diz(de, 'Cedula antiga sem dados');
    expect(await diz(de, 'PULAR')).toContain('Denominação?');
    expect(await diz(de, 'não sei')).toContain('Qual é o preço?');
    await diz(de, 'A combinar');
    const resumo = await diz(de, 'Nota guardada em album desde 1980, bom estado');
    expect(resumo).toContain('Falta: País, Denominação');
    expect(resumo).toContain('*Preço:* A combinar');
    const fim = await diz(de, 'PUBLICAR');
    const lista = await anunciosDa(p.id);
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ estado: 'rascunho', origem: 'robo', titulo: 'Cedula antiga sem dados', preco_centavos: null });
    expect(fim).toContain(`${ORIGEM}/anunciar/${lista[0]!.id}`);
    expect(fim).not.toContain('/anuncio/NUM-');
    // As fotos ficaram no rascunho, prontas para completar no site.
    expect((await fotosDa(p.id)).map((f) => f.anuncio_id)).toEqual([lista[0]!.id, lista[0]!.id]);
    const site = await h('GET', `/api/meus-anuncios/${lista[0]!.id}`, p);
    expect(site.status, site.texto).toBe(200);
  });

  it('número sem vínculo não anuncia; rota da foto exige a assinatura do robô e recusa corpo fora do contrato', async () => {
    await canalPronto();
    const de = '5562988884444';
    expect(await diz(de, 'oi')).toContain('Balcão Numismático');
    expect(await diz(de, '6')).toContain('ainda não está ligado a uma conta');
    expect(await mandaFoto(de)).toContain('escolha *6* no menu');
    expect((await vm('/api/interno/robo/foto', { mensagem_id: id(), de, tipo: 'image/jpeg', imagem_b64: JPEG().toString('base64') }, 'outra-chave-0123456789abcdef0123456789abcdef')).status).toBe(401);
    expect((await vm('/api/interno/robo/foto', { mensagem_id: id(), de, tipo: 'image/gif', imagem_b64: JPEG().toString('base64') })).status).toBe(400);
    expect((await vm('/api/interno/robo/foto', { mensagem_id: id(), de, tipo: 'image/jpeg', imagem_b64: 'não é base64' })).status).toBe(400);
    expect((await vm('/api/interno/robo/mensagem', { mensagem_id: id(), de, texto: '', midia: 'executavel' })).status).toBe(400);
    // Navegador (com Origin) não chega na rota interna.
    const nav = await fetch(`${A.url}/api/interno/robo/foto`, { method: 'POST', headers: { origin: ORIGEM, 'content-type': 'application/json', 'x-ip-teste': novoIp() }, body: '{}' });
    expect(nav.status).toBeGreaterThanOrEqual(400);
  });
});
