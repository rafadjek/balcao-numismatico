import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  IA_CONSENTIMENTO_VERSAO, IA_MSG_INDISPONIVEL, IA_MSG_LIMITE, IA_NAO_SABE, IA_ROTULO, IA_TEXTO_CONSENTIMENTO, INSTRUCAO_IA_ANUNCIO, INSTRUCAO_IA_BUSCA
} from '@balcao/shared/dominio';
import { ROTAS_M2_M4 } from '@balcao/shared/contratos';
import { criarIaGemini } from '../../../apps/bff/src/ia-gemini.ts';
import * as iaSim from '../../simuladores/ia/servidor.ts';
import { ORIGEM, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/**
 * M2 (IA por foto) pela API real: BFF em HTTP, banco local, Storage/processador simulados e o adaptador REAL do Gemini apontado
 * para o simulador (tests/simuladores/ia). A51 a A56, A58 a A60, A62 e a parte local do A63.
 */
let a: Ambiente; let A: Bff; let semChave: Bff;
let sim: Awaited<ReturnType<typeof iaSim.iniciarSimulador>>;
const CHAVE = 'chave-de-teste-gemini-0123456789';
interface Pessoa { id: string; email: string; nome: string; cookie: string; csrf: string }
let seq = 0;
const JPEG = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`ia-${++seq}-${crypto.randomUUID()}`)]);
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: '1 Real 1994', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 9000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', denominacao: '1 Real', ano: 1995, conservacao: 'MBC' } };

const pessoa = async (nome: string): Promise<Pessoa> => {
  const c = await criarConta(a, A, nome);
  const e = await entrar(A, c.email, c.senha);
  return { id: c.id, email: c.email, nome, cookie: e.cookie, csrf: e.csrf };
};
const h = (metodo: string, caminho: string, p: Pessoa | null, corpo?: unknown, bff: Bff = A, cab?: Record<string, string>): Promise<Resp> =>
  http(bff.url, metodo, caminho, { ...(p ? { cookie: p.cookie, csrf: p.csrf } : {}), ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}), ...(cab ? { cab } : {}) });
async function foto(p: Pessoa): Promise<string> {
  const r = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: { origin: ORIGEM, 'content-type': 'image/jpeg', 'x-ip-teste': novoIp(), cookie: p.cookie, 'x-csrf': p.csrf }, body: JPEG() });
  const t = await r.text();
  expect(r.status, t).toBe(201);
  return (JSON.parse(t) as { id: string }).id;
}
const aceitar = async (p: Pessoa, acao: 'aceitou' | 'revogou' = 'aceitou'): Promise<void> => {
  const r = await h('POST', '/api/conta/consentimentos', p, { tipo: 'ia', versao: IA_CONSENTIMENTO_VERSAO, acao }, A, { 'idempotency-key': crypto.randomUUID() });
  expect(r.status, r.texto).toBe(201);
};
/** O PoolBanco dos testes apaga os canais a cada cadastro: liga o canal 'ia' de novo antes de usar. */
const ligarIa = (): Promise<unknown> => a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado) VALUES ('ia', true, 'ok')
  ON CONFLICT (nome) DO UPDATE SET ligado = true, estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL`);
const ia = (p: Pessoa, fotoId: string, tipo: 'anuncio' | 'busca' = 'anuncio', bff: Bff = A, versao = IA_CONSENTIMENTO_VERSAO): Promise<Resp> =>
  h('POST', `/api/ia/${tipo}`, p, { foto_id: fotoId, consentimento_versao: versao }, bff);
const req = (): number => sim.detalhe().requisicoes;

beforeAll(async () => {
  a = await montarAmbiente();
  sim = await iaSim.iniciarSimulador();
  A = await a.criarBff({ ia: criarIaGemini({ chave: CHAVE, modelos: ['gemini-flash-latest', 'gemini-flash-lite-latest'], base: sim.url }) });
  semChave = await a.criarBff();   // sem GOOGLE_GEMINI_API_KEY e sem porta: IA indisponível
}, 300_000);
afterAll(async () => {
  await sim?.encerrar();
  await a?.encerrar();
});

describe('M2: IA por foto', () => {
  it('A52/A59: sem consentimento nada sai (simulador conta 0); aviso cita o Google; revogar faz pedir de novo', async () => {
    expect(IA_TEXTO_CONSENTIMENTO.join(' ')).toMatch(/Google pode usar e revisar/);
    expect(IA_TEXTO_CONSENTIMENTO.join(' ')).toMatch(/não pode ser retirado por nós/);
    const p = await pessoa('Pessoa Consentimento'); const f = await foto(p);
    await ligarIa(); sim.zerar();
    const sem = await ia(p, f);
    expect([sem.status, sem.json.erro?.codigo]).toEqual([409, 'CONSENTIMENTO_NECESSARIO']);
    await aceitar(p);
    const velha = await ia(p, f, 'anuncio', A, 'ia-2020-01-01');
    expect(velha.json.erro?.codigo).toBe('CONSENTIMENTO_NECESSARIO');
    expect(req()).toBe(0);
    await aceitar(p, 'revogou');
    expect((await ia(p, f)).json.erro?.codigo).toBe('CONSENTIMENTO_NECESSARIO');
    expect((await ia(p, f, 'busca')).json.erro?.codigo).toBe('CONSENTIMENTO_NECESSARIO');
    expect(req()).toBe(0);
    await aceitar(p);
    expect((await ia(p, f)).json.disponivel).toBe(true);
    expect(req()).toBe(1);
  });

  it('A53: o pedido leva só a imagem recodificada e a instrução fixa; chave só no cabeçalho; nada da pessoa; com EXIF não envia', async () => {
    const p = await pessoa(`Fulana Unica ${crypto.randomBytes(3).toString('hex')}`); const f = await foto(p);
    await aceitar(p); await ligarIa(); sim.zerar(); sim.cenario('sucesso');
    const r = await ia(p, f);
    expect(r.status, r.texto).toBe(200);
    expect(r.json).toMatchObject({ disponivel: true, rotulo: IA_ROTULO, nao_sabe: [...IA_NAO_SABE], usos_restantes: 9 });
    expect(r.json.sugestao).toEqual({ tipo: 'moeda', titulo: '1 Real 1994 Brasil', campos: { pais: 'Brasil', periodo: 'República', denominacao: '1 Real', ano: 1994, material: 'aço inoxidável' }, conservacao: 'MBC', pecas: [] });
    const u = sim.detalhe().ultimo as iaSim.PedidoIa;
    expect(u.caminho).toBe('/v1beta/models/gemini-flash-latest:generateContent');
    expect(u.cabecalhos['x-goog-api-key']).toBe(CHAVE);
    const corpo = u.corpo as { contents: Array<{ role: string; parts: Array<Record<string, any>> }>; generationConfig: Record<string, unknown> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(Object.keys(corpo).sort()).toEqual(['contents', 'generationConfig']);
    expect(corpo.contents).toHaveLength(1);
    expect(corpo.contents[0]!.parts).toHaveLength(2);
    expect(Object.keys(corpo.contents[0]!.parts[0]!)).toEqual(['inline_data']);
    expect(corpo.contents[0]!.parts[0]!.inline_data.mime_type).toBe('image/webp');
    expect(corpo.contents[0]!.parts[1]).toEqual({ text: INSTRUCAO_IA_ANUNCIO });
    const enviada = Buffer.from(corpo.contents[0]!.parts[0]!.inline_data.data as string, 'base64');
    const guardada = await a.storage.porta.ler(`${f}/480.webp`);
    expect(Buffer.compare(enviada, Buffer.from(guardada as Uint8Array))).toBe(0);   // exatamente o 480 recodificado, nada mais
    expect(enviada.subarray(0, 4).toString('latin1') + enviada.subarray(8, 12).toString('latin1')).toBe('RIFFWEBP');
    expect(corpo.generationConfig).toMatchObject({ responseMimeType: 'application/json' });
    const tudo = JSON.stringify(u);
    for (const proibido of [p.email, p.nome, p.id, f, 'balcao_sessao']) expect(tudo.includes(proibido), proibido).toBe(false);
    expect(u.caminho).not.toContain('key=');
    expect(Object.keys(u.cabecalhos).some((k) => /cookie|x-ip|origin|x-csrf/i.test(k))).toBe(false);
    // foto com metadados (EXIF) no 480: não envia
    const f2 = await foto(p);
    const com = Buffer.from(guardada as Uint8Array); com.write('EXIF', 40, 'latin1');
    expect(await a.storage.porta.apagar(`${f2}/480.webp`)).toBe(true);   // o Storage não sobrescreve
    expect(await a.storage.porta.gravar(`${f2}/480.webp`, new Uint8Array(com))).toBe(true);
    const antes = req();
    expect((await ia(p, f2)).json).toEqual({ disponivel: false, motivo: IA_MSG_INDISPONIVEL });
    expect(req()).toBe(antes);
    expect((await a.q<{ estado: string }>(`SELECT estado FROM balcao.uso_ia WHERE foto_id = $1`, [f2])).map((x) => x.estado)).toEqual(['nao_enviado']);
    // nenhum log com a imagem, a resposta da IA ou a chave
    const log = JSON.stringify(A.log);
    for (const x of [CHAVE, '1 Real 1994 Brasil', (corpo.contents[0]!.parts[0]!.inline_data.data as string).slice(0, 40)]) expect(log).not.toContain(x);
  });

  it('A56/A60: campos proibidos somem; busca só devolve termos (sem "peça igual" nem valor)', async () => {
    const p = await pessoa('Pessoa Proibidos'); const f = await foto(p);
    await aceitar(p); await ligarIa(); sim.cenario('campos_proibidos');
    const r = await ia(p, f);
    expect(r.status, r.texto).toBe(200);
    const s = r.json.sugestao as Record<string, unknown>;
    expect(Object.keys(s).sort()).toEqual(['campos', 'conservacao', 'pecas', 'tipo', 'titulo']);
    expect(s.titulo).toBe('1 Real 1994 Brasil');   // o título com "rara/oportunidade" saiu; o servidor monta com os campos
    expect(s.campos).toEqual({ pais: 'Brasil', periodo: 'República', denominacao: '1 Real', ano: 1994 });   // "prata autêntica" saiu
    for (const x of ['preco', 'valor', 'raridade', 'autentic', 'oportunidade', 'R$']) expect(r.texto.toLowerCase()).not.toContain(x.toLowerCase());
    sim.cenario('sucesso');
    const b = await ia(p, f, 'busca');
    expect(b.status, b.texto).toBe(200);
    expect(b.json).toEqual({ disponivel: true, termos: ['1 Real', 'Brasil', '1994'], rotulo: IA_ROTULO, nao_sabe: [...IA_NAO_SABE], usos_restantes: 8 });
    expect(((sim.detalhe().ultimo as iaSim.PedidoIa).corpo as { contents: Array<{ parts: Array<{ text?: string }> }> }).contents[0]!.parts[1]!.text).toBe(INSTRUCAO_IA_BUSCA);
  });

  it('A51/A54/A63: sem chave, canal desligado, JSON inválido (2 tentativas), timeout (10 s no total) e 429 caem no manual com 200; nada é cobrado', async () => {
    const p = await pessoa('Pessoa Falhas'); const f = await foto(p);
    await aceitar(p); await ligarIa(); sim.zerar();
    const IND = { disponivel: false, motivo: IA_MSG_INDISPONIVEL };
    expect((await ia(p, f, 'anuncio', semChave)).json).toEqual(IND);
    await a.adm.query(`UPDATE balcao.canal SET ligado = false, estado = 'desligado' WHERE nome = 'ia'`);
    expect((await ia(p, f)).json).toEqual(IND);
    expect(req()).toBe(0);
    await ligarIa();
    sim.cenario('json_invalido');
    const j = await ia(p, f);
    expect([j.status, j.json]).toEqual([200, IND]);
    expect(req()).toBe(2);   // A54: no máximo 2 tentativas
    sim.cenario('429');
    expect((await ia(p, f)).json).toEqual(IND);
    expect(req()).toBe(6);   // os dois modelos da lista, duas voltas (Google ocupado costuma passar em segundos)
    sim.cenario('timeout');
    const t0 = Date.now();
    const t = await ia(p, f);
    const dur = Date.now() - t0;
    expect([t.status, t.json]).toEqual([200, IND]);
    expect(dur).toBeGreaterThanOrEqual(9_000);
    expect(dur).toBeLessThan(13_000);
    sim.cenario('404_primeiro');
    const ok = await ia(p, f);
    expect(ok.json.disponivel).toBe(true);
    expect((sim.detalhe().ultimo as iaSim.PedidoIa).caminho).toContain('gemini-flash-lite-latest');
    expect(ok.json.usos_restantes).toBe(9);   // as falhas não contaram
    sim.cenario('sucesso');
    const estados = await a.q<{ estado: string; n: string }>(`SELECT estado, count(*) AS n FROM balcao.uso_ia WHERE conta_id = $1 GROUP BY 1 ORDER BY 1`, [p.id]);
    expect(estados.map((x) => [x.estado, Number(x.n)])).toEqual([['falhou', 3], ['nao_enviado', 1], ['ok', 1]]);   // sem chave = não enviado
  }, 60_000);

  it('A58: 11º uso do dia = 429 "limite do dia" até a meia-noite de Brasília; contador no admin', async () => {
    const p = await pessoa('Pessoa Limite'); const f = await foto(p);
    await aceitar(p); await ligarIa(); sim.cenario('sucesso');
    for (let i = 0; i < 10; i++) expect((await ia(p, f, i % 2 ? 'busca' : 'anuncio')).json.usos_restantes).toBe(9 - i);
    const r = await ia(p, f);
    expect([r.status, r.json.erro?.codigo, r.json.erro?.mensagem]).toEqual([429, 'LIMITE_ATINGIDO', IA_MSG_LIMITE]);
    expect(r.json.erro?.tentar_em).toMatch(/T0[23]:00:00Z$/);   // meia-noite de Brasília em UTC
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    // contador no admin: a cota 'ia' do painel (admin_saude) deixa de ser "sem dado" e mostra o uso do dia.
    // O contrato SaudeAdmin v9 ainda não tem campo para a cota de IA (pendência do CTO): conferido na RPC que o painel usa.
    const adm = await pessoa('Admin IA');
    await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [adm.id]);
    expect((await h('GET', '/api/admin/saude', adm)).status).toBe(200);
    const [cota] = await a.q<{ estado: string; percentual: string | null }>(`SELECT interno.cota_estado('ia') AS estado, interno.cota_percentual('ia') AS percentual`);
    expect(cota?.estado).not.toBe('sem_dado');
    expect(Number(cota?.percentual)).toBeGreaterThan(0);
  });

  it('0241 (A58): falha que chegou à IA conta no teto global e no limite de 20 falhas da conta (21ª = 429); "não enviado" não conta', async () => {
    const p = await pessoa('Pessoa Foto Lisa'); const f = await foto(p);
    await aceitar(p); await ligarIa(); sim.cenario('sucesso');
    await a.adm.query(`UPDATE balcao.uso_ia SET dia = dia - 1`);   // zera o dia para medir a cota global
    const usado = async (): Promise<number> => Number((await a.q<{ usado: string }>(`SELECT usado FROM balcao.cota WHERE recurso = 'ia'`))[0]!.usado);
    const IND = { disponivel: false, motivo: IA_MSG_INDISPONIVEL };
    // sem chave (não chega à IA): 12 vezes, nada contado
    for (let i = 0; i < 12; i++) expect((await ia(p, f, 'anuncio', semChave)).json).toEqual(IND);
    expect(await usado()).toBe(0);
    // foto lisa: a IA responde lixo; cada pedido é 1 reserva (2 chamadas ao simulador) e conta
    sim.cenario('json_invalido'); sim.zerar();
    for (let i = 0; i < 20; i++) expect((await ia(p, f, i % 2 ? 'busca' : 'anuncio')).json, `falha ${i + 1}`).toEqual(IND);
    expect(req()).toBe(40);
    expect(await usado()).toBe(20);
    const r = await ia(p, f);
    expect([r.status, r.json.erro?.codigo, r.json.erro?.mensagem]).toEqual([429, 'LIMITE_ATINGIDO', IA_MSG_LIMITE]);
    expect(req()).toBe(40);   // o 21º nem sai para a IA
    // o teto global já tem as 20 falhas: com teto 21, a 1ª reserva de outra conta passa e a seguinte para
    sim.cenario('sucesso');
    await a.config('ia_teto_dia', 21);
    const q = await pessoa('Pessoa Teto'); const fq = await foto(q); await aceitar(q); await ligarIa();
    expect((await ia(q, fq)).json.disponivel).toBe(true);
    const g = await ia(q, fq);
    expect([g.status, g.json.erro?.codigo]).toEqual([429, 'LIMITE_ATINGIDO']);
    await a.config('ia_teto_dia', 200);
    // o canal segue fechado: resposta inválida é provocável pela pessoa e não derruba a IA de todos
    expect((await a.q<{ estado: string; falhas: number }>(`SELECT estado, falhas FROM balcao.canal WHERE nome = 'ia'`))[0]).toEqual({ estado: 'ok', falhas: 0 });
  }, 120_000);

  it('A55/A62: enviar sem conferir = 422 (campos.conferencia_ia); conferir libera; moderador vê o que veio da IA e o que mudou', async () => {
    const p = await pessoa('Vendedora IA'); const mod = await pessoa('Moderador IA');
    await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [mod.id]);
    const f1 = await foto(p); const f2 = await foto(p);
    await aceitar(p); await ligarIa(); sim.cenario('sucesso');
    expect((await ia(p, f1)).json.disponivel).toBe(true);
    const c = await h('POST', '/api/meus-anuncios', p, DADOS);
    expect(c.status, c.texto).toBe(201);
    const e = await h('PUT', `/api/meus-anuncios/${c.json.id}`, p, { ...DADOS, versao: c.json.versao, declaracao_itens_proibidos: true,
      fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
    expect(e.status, e.texto).toBe(200);
    const env = await h('POST', `/api/meus-anuncios/${c.json.id}/acoes`, p, { acao: 'enviar', versao: e.json.versao });
    expect([env.status, env.json.erro?.codigo]).toEqual([422, 'VALIDACAO_INCOMPLETA']);
    expect(Object.keys(env.json.erro?.campos ?? {})).toEqual(['conferencia_ia']);
    const outro = await pessoa('Outro IA');
    expect([403, 404]).toContain((await h('PUT', `/api/meus-anuncios/${c.json.id}/conferencia-ia`, outro, { campos: ['titulo'], conferido: true, versao: e.json.versao })).status);
    expect((await h('PUT', `/api/meus-anuncios/${c.json.id}/conferencia-ia`, p, { campos: ['preco'], conferido: true, versao: e.json.versao })).status).toBe(400);
    // 0241: a lista vem da sugestão guardada; a tela mandar [] não apaga a origem dos campos
    const conf = await h('PUT', `/api/meus-anuncios/${c.json.id}/conferencia-ia`, p, { campos: [], conferido: true, versao: e.json.versao });
    expect([conf.status, conf.json]).toEqual([200, { aceito: true }]);
    const ok = await h('POST', `/api/meus-anuncios/${c.json.id}/acoes`, p, { acao: 'enviar', versao: e.json.versao });
    expect(ok.status, ok.texto).toBe(200);
    const d = await h('GET', `/api/moderacao/anuncios/${c.json.id}`, mod);
    expect(d.status, d.texto).toBe(200);
    expect(d.json.origem).toBe('ia');
    expect(d.json.ia.campos).toEqual([
      { campo: 'tipo', sugerido: 'moeda', alterado: false },
      { campo: 'titulo', sugerido: '1 Real 1994 Brasil', alterado: true },
      { campo: 'pais', sugerido: 'Brasil', alterado: false },
      { campo: 'periodo', sugerido: 'República', alterado: true },
      { campo: 'denominacao', sugerido: '1 Real', alterado: false },
      { campo: 'ano', sugerido: '1994', alterado: true },
      { campo: 'material', sugerido: 'aço inoxidável', alterado: true },
      { campo: 'conservacao', sugerido: 'MBC', alterado: false }
    ]);
  });

  it('A40/A15: rotas do M2 recusam sem sessão, sem CSRF e Origin estranho; conta suspensa não usa a IA de anúncio; foto alheia = 404', async () => {
    const p = await pessoa('Dona Foto'); const x = await pessoa('Estranha'); const f = await foto(p);
    await aceitar(x); await ligarIa();
    for (const r of ROTAS_M2_M4.filter((y) => y.marco === 'M2')) {
      const caminho = `/api${r.caminho.replace(':id', crypto.randomUUID())}`;
      const corpo = r.caminho.includes('conferencia') ? { campos: [], conferido: true, versao: 1 } : { foto_id: f, consentimento_versao: IA_CONSENTIMENTO_VERSAO };
      expect([401, 403], r.id).toContain((await http(A.url, r.metodo, caminho, { corpo, ip: novoIp() })).status);
      expect((await http(A.url, r.metodo, caminho, { corpo, cookie: x.cookie, ip: novoIp() })).status, `${r.id} sem csrf`).toBe(403);
      expect((await http(A.url, r.metodo, caminho, { corpo, cookie: x.cookie, csrf: x.csrf, origem: 'https://evil.test', ip: novoIp() })).status, `${r.id} origem`).toBe(403);
    }
    sim.zerar();
    expect((await ia(x, f)).status).toBe(404);
    expect(req()).toBe(0);
    await a.adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [x.id]);
    const fx = await foto(p);   // qualquer id: a suspensão vem antes
    expect((await ia(x, fx)).json.erro?.codigo).toBe('CONTA_SUSPENSA');
    expect(req()).toBe(0);
  });

  it('v10: a sessão diz se a IA pode ser oferecida (chave no servidor e, logado, canal ligado)', async () => {
    const p = await pessoa('Sessao Ia Ficticia');
    const sessao = async (bff: Bff, quem: Pessoa | null) => (await h('GET', '/api/sessao', quem, undefined, bff)).json as Record<string, unknown>;
    expect(await sessao(semChave, null)).toEqual({ visitante: true, ia_disponivel: false });
    expect(await sessao(A, null)).toEqual({ visitante: true, ia_disponivel: true });
    await ligarIa();
    expect((await sessao(A, p)).ia_disponivel).toBe(true);
    expect((await sessao(semChave, p)).ia_disponivel).toBe(false);   // canal ligado, mas sem chave
    await a.adm.query(`UPDATE balcao.canal SET ligado = false, estado = 'desligado' WHERE nome = 'ia'`);
    expect((await sessao(A, p)).ia_disponivel).toBe(false);
    await a.adm.query(`UPDATE balcao.canal SET ligado = true, estado = 'degradado', aberto_ate = now() + interval '10 minutes' WHERE nome = 'ia'`);
    expect((await sessao(A, p)).ia_disponivel).toBe(false);          // circuito aberto
    await ligarIa();
  });
});
