import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assinarChamada } from '../../../apps/agendador/src/assinatura.ts';
import { ORIGEM, criarConta, entrar, http, montarAmbiente, novoIp, sha, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/**
 * M3 pela API real: site (alertas, vínculo do WhatsApp, admin) e a VM do robô (mensagem, reservar, resultado, estado) com assinatura própria.
 * O "WhatsApp" é a própria sequência de chamadas que a VM faria: o teste manda a mensagem, reserva o envio e confere o texto.
 */
let a: Ambiente; let A: Bff; let semRobo: Bff;
const ROBO_HMAC = 'chave-de-teste-robo-0123456789abcdef0123456789';
const ROBO_NUMERO = '5561999990000';
interface Pessoa { id: string; cookie: string; csrf: string; hash: string }
const pessoa = async (nome: string): Promise<Pessoa> => {
  const c = await criarConta(a, A, nome);
  const e = await entrar(A, c.email, c.senha);
  const token = e.cookie.split(';')[0]!.split('=').slice(1).join('=');
  return { id: c.id, cookie: e.cookie, csrf: e.csrf, hash: sha(token) };
};
const h = (metodo: string, caminho: string, p: Pessoa | null, corpo?: unknown, bff: Bff = A): Promise<Resp> =>
  http(bff.url, metodo, caminho, { ...(p ? { cookie: p.cookie, csrf: p.csrf } : {}), ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}) });

/** Chamada da VM: corpo JSON assinado com a chave do robô (sem Origin). */
async function vm(caminho: string, corpo: unknown, bff: Bff = A, chave = ROBO_HMAC): Promise<Resp> {
  const txt = JSON.stringify(corpo);
  const cab = await assinarChamada({ chave, metodo: 'POST', caminho, corpo: txt, agora: Date.now() });
  const r = await fetch(`${bff.url}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json', ...cab }, body: txt });
  const texto = await r.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(texto) as Record<string, unknown>; } catch { /* sem corpo */ }
  return { status: r.status, headers: r.headers, texto, json } as Resp;
}
let msg = 0;
const mandar = (de: string, texto: string): Promise<Resp> => vm('/api/interno/robo/mensagem', { mensagem_id: `m-${++msg}-${crypto.randomUUID()}`, de, texto });
/** Tira da fila tudo o que está pronto, marcando como enviado (o espaço entre envios é zerado no teste). */
async function entregar(): Promise<Array<{ id: number; para: string; texto: string; opcoes?: string[] }>> {
  const saiu: Array<{ id: number; para: string; texto: string; opcoes?: string[] }> = [];
  for (let i = 0; i < 10; i++) {
    await a.adm.query(`UPDATE balcao.wa_envio SET enviado_em = enviado_em - interval '1 hour' WHERE estado = 'enviado'`);
    const r = await vm('/api/interno/robo/reservar', { executor: 'vm-teste' });
    expect(r.status, r.texto).toBe(200);
    const job = r.json.job as { id: number; para: string; texto: string; opcoes?: string[] } | null;
    if (!job) break;
    saiu.push(job);
    const f = await vm('/api/interno/robo/resultado', { id: job.id, executor: 'vm-teste', resultado: 'enviado' });
    expect(f.status, f.texto).toBe(200);
  }
  return saiu;
}
/** O PoolBanco dos testes apaga os canais a cada cadastro: deixa o WhatsApp pronto (ligado, chip confirmado, aparelho conectado). */
async function canalPronto(): Promise<void> {
  await a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado, chip_confirmado_em) VALUES ('whatsapp', true, 'ok', now())
    ON CONFLICT (nome) DO UPDATE SET ligado = true, estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL, chip_confirmado_em = now()`);
  await a.adm.query(`UPDATE balcao.wa_conexao SET estado = 'conectado', qr = NULL, qr_expira_em = NULL`);
}
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda 960 Reis 1868 Imperio', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 125000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', denominacao: '960 Réis', ano: 1868, material: 'Prata', conservacao: 'MBC' } };
async function anuncioAtivo(p: Pessoa, titulo = DADOS.titulo): Promise<number> {
  const ctx = JSON.stringify({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
  const cr = (await a.adm.query<{ r: { status: number; corpo: Record<string, unknown> } }>(`SELECT api.anuncio_criar($1, $2::jsonb, $3::jsonb) AS r`, [p.hash, ctx, JSON.stringify({ ...DADOS, titulo })])).rows[0]!.r;
  expect(cr.status, JSON.stringify(cr.corpo)).toBe(201);
  await a.adm.query(`UPDATE balcao.anuncio SET estado = 'ativo', aprovado_em = now() WHERE id = $1`, [cr.corpo.id]);
  return Number((await a.adm.query<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [cr.corpo.id])).rows[0]!.numero);
}

beforeAll(async () => {
  a = await montarAmbiente();
  A = await a.criarBff({ env: { ROBO_HMAC, WHATSAPP_ROBO_NUMERO: ROBO_NUMERO } });
  semRobo = await a.criarBff();
}, 300_000);
afterAll(async () => { await a?.encerrar(); });

describe('M3: robô do WhatsApp pela VM', () => {
  it('sem ROBO_HMAC as rotas do robô respondem 503; assinatura errada ou de outra chave é recusada; Origin de navegador é recusado', async () => {
    expect((await vm('/api/interno/robo/estado', { estado: 'conectado' }, semRobo)).status).toBe(503);
    expect((await vm('/api/interno/robo/estado', { estado: 'conectado' }, A, a.env.TICK_HMAC as string)).status).toBe(401);
    const r = await fetch(`${A.url}/api/interno/robo/estado`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGEM }, body: '{}' });
    expect(r.status).toBe(403);
  });

  it('menu, busca com links do site (nunca telefone), SIM cria o alerta e o número só aparece cifrado no banco', async () => {
    const vend = await pessoa('Vendedor Robo');
    await canalPronto();
    const num = await anuncioAtivo(vend);
    const de = '5511988887777';
    expect((await mandar(de, 'Oi')).status).toBe(200);
    let saiu = await entregar();
    expect(saiu.length).toBe(1);
    expect(saiu[0]!.para).toBe(de);
    // Opções do menu saem à parte (a VM as manda como enquete); o texto não leva a lista.
    // número sem conta ligada: menu de comprador (pedido do Rafael, 07/12/2026)
    expect(saiu[0]!.opcoes).toEqual(['Buscar peças', 'Meus alertas', 'Catálogo do dia', 'Quero vender também']);
    expect(saiu[0]!.texto).not.toContain('⟦');
    await mandar(de, '1');
    expect((await entregar())[0]!.texto).toContain('O que você procura?');
    await mandar(de, 'reis 1868');
    saiu = await entregar();
    expect(saiu[0]!.texto).toContain(`${ORIGEM}/anuncio/NUM-${num}`);
    expect(saiu[0]!.opcoes).toEqual(['Sim, me avise', 'Não, obrigado', 'Voltar ao menu']);
    await mandar(de, 'Sim, me avise');
    saiu = await entregar();
    expect(saiu[0]!.texto).toContain('Vou avisar aqui');
    // O número nunca fica em claro no banco: só HMAC e cifra.
    const linhas = (await a.adm.query(`SELECT * FROM balcao.wa_contato`)).rows;
    expect(JSON.stringify(linhas)).not.toContain(de);
    expect(JSON.stringify((await a.adm.query(`SELECT * FROM balcao.wa_envio`)).rows)).not.toContain(de);
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.alerta WHERE whatsapp AND numero_hmac IS NOT NULL`)).rows[0].n)).toBe(1);
  });

  it('vínculo pelo código do site, alertas no site e no WhatsApp, peça nova vira sino e mensagem com o link; SAIR cancela tudo', async () => {
    const dono = await pessoa('Colecionador Vinculo');
    const vend = await pessoa('Vendedor Dois');
    await canalPronto();
    const de = '5521977776666';
    // Sem vínculo: WhatsApp no alerta pede consentimento.
    expect((await h('POST', '/api/alertas', dono, { filtros: { q: 'cruzeiro' }, canais: ['whatsapp'] })).status).toBe(409);
    const cod = await h('POST', '/api/conta/whatsapp/codigo', dono, {});
    expect(cod.status, cod.texto).toBe(200);
    expect(cod.json.link).toBe(`https://wa.me/${ROBO_NUMERO}?text=VINCULAR%20${cod.json.codigo}`);
    expect((await h('POST', '/api/conta/whatsapp/codigo', dono, {})).status).toBe(429);
    await mandar(de, 'oi');
    await mandar(de, '2');
    let saiu = await entregar();
    expect(saiu.at(-1)!.texto).toContain('ainda não está ligado');
    await mandar(de, 'VINCULAR 000000');
    expect((await entregar())[0]!.texto).toContain('Código inválido');
    await mandar(de, `vincular ${cod.json.codigo}`);
    expect((await entregar())[0]!.texto).toContain('está ligado à sua conta');
    const sit = await h('GET', '/api/conta/whatsapp', dono);
    expect(sit.json).toMatchObject({ vinculado: true, alertas: false, robo_numero: ROBO_NUMERO });
    // SIM no robô dá o opt-in; aí o site aceita WhatsApp no alerta.
    await mandar(de, '1');
    await mandar(de, 'cruzeiro');
    await mandar(de, 'SIM');
    await entregar();
    const cr = await h('POST', '/api/alertas', dono, { filtros: { tipo: 'cedula' }, canais: ['site', 'whatsapp'] });
    expect(cr.status, cr.texto).toBe(201);
    const lista = await h('GET', '/api/alertas', dono);
    expect(lista.status, lista.texto).toBe(200);
    expect((lista.json.itens as unknown[]).length).toBe(2);
    expect((lista.json.whatsapp as Record<string, unknown>).alertas).toBe(true);
    // Peça nova: sino no site e mensagem no WhatsApp com o endereço do site no lugar de {site}.
    const num = await anuncioAtivo(vend, 'Cedula 1 Cruzeiro 1943 serie A');
    const avisos = await h('GET', '/api/notificacoes', dono);
    expect(JSON.stringify(avisos.json)).toContain('Apareceu uma peça para o seu alerta');
    saiu = await entregar();
    expect(saiu.some((j) => j.para === de && j.texto.includes(`${ORIGEM}/anuncio/NUM-${num}`))).toBe(true);
    expect(saiu.every((j) => !j.texto.includes('{site}'))).toBe(true);
    // SAIR (com acento e caixa diferentes) para tudo e manda uma confirmação.
    await anuncioAtivo(vend, 'Cedula 2 Cruzeiros 1944');
    await mandar(de, ' Saír! ');
    saiu = (await entregar()).filter((j) => j.para === de);
    expect(saiu.map((j) => j.texto)).toHaveLength(1);
    expect(saiu[0]!.texto).toContain('não vai mais receber');
    expect(Number((await a.adm.query(`SELECT count(*) AS n FROM balcao.alerta WHERE conta_id = $1 AND whatsapp`, [dono.id])).rows[0].n)).toBe(0);
    // Apagar alerta e desvincular.
    const id = (lista.json.itens as Array<{ id: string }>)[0]!.id;
    expect((await h('DELETE', `/api/alertas/${id}`, dono)).status).toBe(204);
    expect((await h('DELETE', '/api/conta/whatsapp', dono)).status).toBe(204);
    expect((await h('GET', '/api/conta/whatsapp', dono)).json.vinculado).toBe(false);
  });

  it('VENDIDO pelo robô só vale para anúncio da conta vinculada', async () => {
    const dono = await pessoa('Vendedor Whats');
    const outro = await pessoa('Outro Vendedor');
    await canalPronto();
    const meu = await anuncioAtivo(dono, 'Moeda 500 Reis 1900');
    const alheio = await anuncioAtivo(outro, 'Moeda 1000 Reis 1900');
    const de = '5531966665555';
    const cod = await h('POST', '/api/conta/whatsapp/codigo', dono, {});
    await mandar(de, `VINCULAR ${cod.json.codigo}`);
    await mandar(de, `vendido #NUM-${alheio}`);
    const antes = (await entregar()).filter((j) => j.para === de);
    await mandar(de, `VENDIDO NUM-${meu}`);
    const saiu = [...antes, ...(await entregar()).filter((j) => j.para === de)];
    expect(saiu.map((j) => j.texto).join('\n')).toContain('Não achei esse anúncio');
    expect(saiu.at(-1)!.texto).toContain('foi marcado como vendido');
    const est = (await a.adm.query(`SELECT numero, estado FROM balcao.anuncio WHERE numero IN ($1, $2) ORDER BY numero`, [meu, alheio])).rows;
    expect(Object.fromEntries(est.map((r) => [Number(r.numero), r.estado]))).toEqual({ [meu]: 'vendido', [alheio]: 'ativo' });
  });

  it('admin: estado do aparelho, QR só com senha confirmada e chip exclusivo; quem não é admin não vê', async () => {
    const adm = await pessoa('Admin Whats');
    const comum = await pessoa('Pessoa Comum');
    await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [adm.id]);
    await a.adm.query(`DELETE FROM balcao.canal WHERE nome = 'whatsapp'`);   // sem a linha do canal o painel ainda responde (desligado)
    const vazio = await h('GET', '/api/admin/whatsapp', adm);
    expect(vazio.status, vazio.texto).toBe(200);
    expect(vazio.json).toMatchObject({ ligado: false, estado: 'desligado' });
    await canalPronto();
    expect((await h('GET', '/api/admin/whatsapp', comum)).status).toBe(403);
    expect((await vm('/api/interno/robo/estado', { estado: 'aguardando_qr', qr: '2@QRDETESTE,abc,def,ghi' })).status).toBe(200);
    const s = await h('GET', '/api/admin/whatsapp', adm);
    expect(s.status, s.texto).toBe(200);
    expect(s.json).toMatchObject({ conexao: 'aguardando_qr', qr: null });
    const qr = await h('GET', '/api/admin/whatsapp/qr', adm);
    expect([200, 403]).toContain(qr.status);
    if (qr.status === 200) expect(qr.json.qr).toBe('2@QRDETESTE,abc,def,ghi');
    else expect(qr.json.erro).toMatchObject({ codigo: 'REAUTENTICACAO_NECESSARIA' });
    await a.adm.query(`UPDATE balcao.sessao SET reautenticada_em = now() WHERE conta_id = $1`, [adm.id]);
    const qr2 = await h('GET', '/api/admin/whatsapp/qr', adm);
    expect(qr2.status, qr2.texto).toBe(200);
    expect(qr2.json.qr).toBe('2@QRDETESTE,abc,def,ghi');
    const chip = await h('POST', '/api/admin/whatsapp/chip', adm, { confirmacao: true });
    expect(chip.status, chip.texto).toBe(200);
    expect(typeof chip.json.chip_confirmado_em).toBe('string');
  });
});
