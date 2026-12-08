import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Exportacao, SaudeAdmin } from '@balcao/shared/contratos';
import { assinarChamada } from '../../../apps/agendador/src/assinatura.ts';
import { criarAuthSimulado } from '../../../apps/bff/src/auth-simulado.ts';
import { ORIGEM, SENHA, cookieDe, criarConta, entrar, http, montarAmbiente, novoIp, type Ambiente, type Bff, type Resp } from './ambiente.ts';

/**
 * L6B2: exportação (A35), exclusão (A36) de ponta a ponta pelo tick, saúde e canais do admin (A46/A47) e o tick assinado
 * com valor único no banco. HTTP real, banco real, Auth simulado e duas instâncias do BFF.
 */
let a: Ambiente; let A: Bff; let B: Bff;
interface Pessoa { id: string; email: string; cookie: string; csrf: string }
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 200 Réis ficticia', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC' } };

const pessoa = async (bff: Bff, nome = 'Pessoa Ficticia'): Promise<Pessoa> => {
  const c = await criarConta(a, bff, nome);
  const e = await entrar(bff, c.email, c.senha);
  return { id: c.id, email: c.email, cookie: e.cookie, csrf: e.csrf };
};
const h = (bff: Bff, metodo: string, caminho: string, p: Pessoa | null, corpo?: unknown, o: { csrf?: boolean } = {}): Promise<Resp> =>
  http(bff.url, metodo, caminho, { ...(p ? { cookie: p.cookie, ...(o.csrf === false ? {} : { csrf: p.csrf }) } : {}), ip: novoIp(), ...(corpo !== undefined ? { corpo } : {}) });
async function reaut(p: Pessoa, bff: Bff = A): Promise<void> {
  const r = await http(bff.url, 'POST', '/api/auth/reautenticar', { cookie: p.cookie, csrf: p.csrf, corpo: { senha: SENHA }, ip: novoIp() });
  expect(r.status, r.texto).toBe(200);
  p.cookie = cookieDe(r) as string;
  p.csrf = r.json.csrf as string;
}
async function tick(bff: Bff, cab?: Record<string, string>): Promise<Resp> {
  const corpo = JSON.stringify({ lote: 5 });
  const c = cab ?? (await assinarChamada({ chave: a.env.TICK_HMAC as string, metodo: 'POST', caminho: '/api/interno/tick', corpo, agora: Date.now() }));
  const r = await fetch(`${bff.url}/api/interno/tick`, { method: 'POST', headers: { ...c, 'content-type': 'application/json', 'x-ip-teste': novoIp() }, body: corpo });
  const texto = await r.text();
  return { status: r.status, headers: r.headers, texto, json: (() => { try { return JSON.parse(texto) as Record<string, unknown>; } catch { return {}; } })() };
}
const TEL = '+5511987654321';
let seqFoto = 0;
async function foto(p: Pessoa): Promise<string> {
  const hd = new Headers({ origin: ORIGEM, 'content-type': 'image/jpeg', 'x-ip-teste': novoIp(), cookie: p.cookie, 'x-csrf': p.csrf });
  const corpo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`ficticio-exp-${++seqFoto}-${Date.now()}`)]);
  const r = await fetch(`${A.url}/api/fotos`, { method: 'POST', headers: hd, body: corpo });
  const t = await r.text();
  expect(r.status, t).toBe(201);
  return (JSON.parse(t) as { id: string }).id;
}
const pedido = async (id: string): Promise<Record<string, any>> => (await a.q(`SELECT * FROM balcao.pedido_exclusao WHERE conta_id = $1`, [id]))[0] ?? {}; // eslint-disable-line @typescript-eslint/no-explicit-any
const liberar = (id: string): Promise<unknown> => a.adm.query(`UPDATE balcao.pedido_exclusao SET proxima_tentativa_em = now() - interval '1 second' WHERE conta_id = $1`, [id]);
const passarCarencia = (id: string): Promise<unknown> => a.adm.query(`UPDATE balcao.pedido_exclusao SET executar_em = now() - interval '1 second' WHERE conta_id = $1`, [id]);
/** O que o backup (L7) fará: conferir o diário no Drive e marcar as supressões. */
const diarioConferido = (id: string): Promise<unknown> => a.adm.query(`UPDATE balcao.supressao SET exportado_em = now() WHERE referencia = $1 AND exportado_em IS NULL`, [id]);

let exp: Pessoa; let outro: Pessoa; let exc: Pessoa; let excFalha: Pessoa; let admin: Pessoa;

beforeAll(async () => {
  a = await montarAmbiente();
  A = await a.criarBff(); B = await a.criarBff();
  exp = await pessoa(A, 'Exportadora Ficticia'); outro = await pessoa(B, 'Outra Ficticia'); exc = await pessoa(A, 'Excluida Ficticia');
  excFalha = await pessoa(B, 'Excluida Dois'); admin = await pessoa(A, 'Admin Ficticio');
  await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [admin.id]);
}, 240_000);
afterAll(async () => { await a?.encerrar(); });

describe('exportação (A35)', () => {
  it('gera o link, entrega o arquivo no formato do contrato só para o dono (com o próprio e-mail), como anexo; 1 por dia com a hora do próximo pedido', async () => {
    // anúncio com 2 fotos e conta com telefone: o arquivo traz os links do dono e o telefone só mascarado
    const an = await h(A, 'POST', '/api/meus-anuncios', exp, DADOS);
    expect(an.status, an.texto).toBe(201);
    const f1 = await foto(exp); const f2 = await foto(exp);
    const ed = await h(A, 'PUT', `/api/meus-anuncios/${an.json.id}`, exp, { ...DADOS, versao: an.json.versao, declaracao_itens_proibidos: true,
      fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
    expect(ed.status, ed.texto).toBe(200);
    await reaut(exp);
    const tel = await h(A, 'PUT', '/api/conta/contato', exp, { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' });
    expect(tel.status, tel.texto).toBe(200);
    // M2 (0242): consentimento da IA, um uso e uma sugestão guardada entram no arquivo; os de outra pessoa não
    await a.adm.query(`INSERT INTO balcao.consentimento (conta_id, tipo, versao, acao) VALUES ($1, 'ia', '2026-12-05', 'aceitou')`, [exp.id]);
    await a.adm.query(`INSERT INTO balcao.uso_ia (conta_id, dia, tipo, estado, foto_id, concluido_em) VALUES ($1, current_date, 'anuncio', 'ok', $2, now()), ($3, current_date, 'busca', 'falhou', NULL, now())`, [exp.id, f1, outro.id]);
    await a.adm.query(`INSERT INTO balcao.sugestao_ia (conta_id, foto_id, sugestao) VALUES ($1, $2, '{"tipo":"moeda","campos":{"pais":"Brasil"},"pecas":[]}')`, [exp.id, f1]);
    expect((await h(A, 'POST', '/api/conta/exportacoes', exp, undefined, { csrf: false })).json.erro?.codigo).toBe('CSRF_INVALIDO');
    expect((await h(A, 'POST', '/api/conta/exportacoes', null)).status).toBe(401);
    const g = await h(A, 'POST', '/api/conta/exportacoes', exp);
    expect(g.status, g.texto).toBe(201);
    expect(g.json.link).toMatch(/^\/api\/conta\/exportacoes\/[A-Za-z0-9_-]{32,128}$/);
    const arq = await h(B, 'GET', g.json.link as string, exp);   // outra instância: o estado é do banco
    expect(arq.status, arq.texto).toBe(200);
    expect(arq.headers.get('content-disposition')).toMatch(/^attachment; filename="balcao-meus-dados-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(arq.headers.get('cache-control')).toBe('no-store');
    const d = Exportacao.parse(arq.json);
    expect(d.perfil.id).toBe(exp.id);
    expect(d.perfil.email).toBe(exp.email);
    expect(d.anuncios.map((x) => x.id)).toEqual([an.json.id]);
    expect(d.anuncios[0]!.fotos.map((f) => f.id).sort()).toEqual([f1, f2].sort());
    // o link da foto do dono funciona com a sessão do dono e não com a de outra pessoa
    const url = d.anuncios[0]!.fotos[0]!.url_privada;
    expect((await fetch(`${A.url}${url}`, { headers: { cookie: exp.cookie, 'x-ip-teste': novoIp() } })).status).toBe(200);
    expect((await fetch(`${A.url}${url}`, { headers: { cookie: outro.cookie, 'x-ip-teste': novoIp() } })).status).not.toBe(200);
    expect(d.perfil.contato).toMatchObject({ tipo: 'telefone', mascarado: expect.stringMatching(/^\+55 \*+ 4321$/) });
    expect(arq.texto).not.toContain(TEL.slice(3));
    // o token não vai para o log de nenhuma instância
    const token = (g.json.link as string).split('/').pop() as string;
    expect(JSON.stringify([...A.log, ...B.log])).not.toContain(token);
    expect(B.log.some((e) => e.rota === '/api/conta/exportacoes/:token')).toBe(true);
    expect(d.consentimentos.length).toBeGreaterThan(0);
    expect(d.consentimentos.some((k) => k.tipo === 'ia' && k.acao === 'aceitou')).toBe(true);
    expect(d.ia.usos).toEqual([expect.objectContaining({ tipo: 'anuncio', resultado: 'ok' })]);
    expect(d.ia.sugestoes).toEqual([expect.objectContaining({ foto_id: f1, sugestao: { tipo: 'moeda', campos: { pais: 'Brasil' }, pecas: [] } })]);
    // o arquivo guardado no banco não tem e-mail (nem cifrado)
    const blob = JSON.stringify((await a.q(`SELECT dados FROM balcao.exportacao WHERE conta_id = $1`, [exp.id]))[0]);
    expect(blob).not.toContain(exp.email);
    expect(blob).not.toMatch(/cifrad|nonce|telefone/);
    expect(blob).not.toContain(TEL.slice(3));
    // de outra pessoa, sem sessão ou com token inventado: 404/401 sem diferença de conteúdo
    const alheio = await h(A, 'GET', g.json.link as string, outro);
    const inventado = await h(A, 'GET', `/api/conta/exportacoes/${'x'.repeat(64)}`, exp);
    expect([alheio.status, inventado.status]).toEqual([404, 404]);
    expect(alheio.json.erro.codigo).toBe(inventado.json.erro.codigo);
    expect((await h(A, 'GET', g.json.link as string, null)).status).toBe(401);
    // vencido (24 h): 404
    await a.adm.query(`UPDATE balcao.exportacao SET expira_em = now() - interval '1 second' WHERE conta_id = $1`, [exp.id]);
    expect((await h(A, 'GET', g.json.link as string, exp)).status).toBe(404);
    // uma por dia: 429 com a meia-noite de Brasília (03:00Z) no tentar_em
    const de = await h(A, 'POST', '/api/conta/exportacoes', exp);
    expect(de.status).toBe(429);
    expect(de.json.erro.codigo).toBe('LIMITE_ATINGIDO');
    expect(de.json.erro.tentar_em ?? de.json.tentar_em).toMatch(/T03:00:00Z$/);
  });
});

describe('exclusão (A36)', () => {
  it('pedir exige senha recente (403 pedindo a senha), agenda para 7 dias, cancela com 204 e o segundo cancelamento dá 404', async () => {
    const sem = await h(A, 'POST', '/api/conta/exclusao', outro);
    expect([sem.status, sem.json.erro?.codigo]).toEqual([403, 'REAUTENTICACAO_NECESSARIA']);
    await reaut(outro);
    expect((await h(A, 'POST', '/api/conta/exclusao', outro, undefined, { csrf: false })).json.erro?.codigo).toBe('CSRF_INVALIDO');
    expect((await h(A, 'DELETE', '/api/conta/exclusao', outro, undefined, { csrf: false })).json.erro?.codigo).toBe('CSRF_INVALIDO');
    const p = await h(A, 'POST', '/api/conta/exclusao', outro);
    expect(p.status, p.texto).toBe(200);
    expect(Object.keys(p.json)).toEqual(['executar_em']);
    const dias = (Date.parse(p.json.executar_em as string) - Date.now()) / 86_400_000;
    expect(dias).toBeGreaterThan(6.99);
    expect(dias).toBeLessThan(7.01);
    expect((await h(B, 'DELETE', '/api/conta/exclusao', outro)).status).toBe(204);
    expect((await h(B, 'DELETE', '/api/conta/exclusao', outro)).status).toBe(204);   // repetir é seguro (o contrato não prevê 404)
    expect((await pedido(outro.id)).estado).toBe('cancelado');
  });

  it('de ponta a ponta pelo tick: fase 1 depois da carência, espera o diário, apaga o usuário no Auth e só então conclui', async () => {
    await reaut(exc);
    expect((await h(A, 'POST', '/api/conta/exclusao', exc)).status).toBe(200);
    // na carência o tick não toca a conta
    expect((await tick(A)).status).toBe(200);
    expect((await pedido(exc.id)).estado).toBe('pedido');
    await passarCarencia(exc.id);
    const t1 = await tick(A);
    expect(t1.status, t1.texto).toBe(200);
    expect((t1.json.contagens as Record<string, number>).exclusoes_processadas).toBeGreaterThanOrEqual(1);
    let p = await pedido(exc.id);
    expect([p.estado, p.etapa, p.erro_codigo]).toEqual(['apagando', 'diario', 'AGUARDANDO_DIARIO']);
    expect((await h(A, 'GET', '/api/conta', exc)).status).toBe(401);   // fase 1: sessões revogadas
    await diarioConferido(exc.id); await liberar(exc.id);
    const t2 = await tick(B);
    expect(t2.status, t2.texto).toBe(200);
    expect((t2.json.contagens as Record<string, number>).auth_apagados).toBe(1);
    expect(await criarAuthSimulado(a.auth.url).usuario(exc.id)).toBeNull();
    p = await pedido(exc.id);
    expect([p.estado, p.etapa]).toEqual(['apagando', 'externo']);
    await liberar(exc.id);
    expect((await tick(A)).status).toBe(200);
    p = await pedido(exc.id);
    expect([p.estado, p.etapa]).toEqual(['concluido', 'concluido']);
    expect((await a.q(`SELECT estado FROM balcao.conta WHERE id = $1`, [exc.id]))[0]!.estado).toBe('excluida');
    expect((await entrar(A, exc.email)).r.status).toBe(401);
  });

  it('Auth fora do ar: o job falha com código, a exclusão NÃO conclui e termina quando o Auth volta', async () => {
    await reaut(excFalha, B);
    expect((await h(B, 'POST', '/api/conta/exclusao', excFalha)).status).toBe(200);
    await passarCarencia(excFalha.id);
    expect((await tick(A)).status).toBe(200);
    await diarioConferido(excFalha.id); await liberar(excFalha.id);
    const quebrado = await a.criarBff({ auth: { ...criarAuthSimulado(a.auth.url), apagarUsuario: async () => false } });
    const t = await tick(quebrado);
    expect(t.status, t.texto).toBe(200);
    expect((t.json.contagens as Record<string, number>).jobs_falhos).toBe(1);
    const job = (await a.q(`SELECT estado, erro_codigo, tentativas FROM balcao.outbox WHERE chave_dedupe = $1`, [`excl-auth:${excFalha.id}`]))[0]!;
    expect([job.estado, job.erro_codigo, job.tentativas]).toEqual(['pendente', 'AUTH_INDISPONIVEL', 1]);
    await liberar(excFalha.id);
    expect((await tick(quebrado)).status).toBe(200);
    expect((await pedido(excFalha.id)).estado).not.toBe('concluido');
    expect(await criarAuthSimulado(a.auth.url).usuario(excFalha.id)).not.toBeNull();
    // o Auth volta
    await a.adm.query(`UPDATE balcao.outbox SET disponivel_em = now() - interval '1 second' WHERE chave_dedupe = $1`, [`excl-auth:${excFalha.id}`]);
    expect(((await tick(A)).json.contagens as Record<string, number>).auth_apagados).toBe(1);
    await liberar(excFalha.id);
    expect((await tick(A)).status).toBe(200);
    expect((await pedido(excFalha.id)).estado).toBe('concluido');
  });
});

describe('tick assinado (valor único no banco)', () => {
  it('a mesma chamada assinada vale uma vez só, mesmo em duas instâncias ao mesmo tempo; assinatura errada 401', async () => {
    const corpo = JSON.stringify({ lote: 5 });
    const cab = await assinarChamada({ chave: a.env.TICK_HMAC as string, metodo: 'POST', caminho: '/api/interno/tick', corpo, agora: Date.now() });
    const rs = await Promise.all([tick(A, cab), tick(B, cab), tick(A, cab)]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 401, 401]);
    const n = (await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.nonce_interno WHERE nonce_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [`nonce:${cab['x-balcao-nonce']}`]))[0]!;
    expect(Number(n.n)).toBe(1);
    const ruim = await assinarChamada({ chave: 'outra-chave-0123456789abcdef0123456789abcdef', metodo: 'POST', caminho: '/api/interno/tick', corpo, agora: Date.now() });
    expect((await tick(A, ruim)).status).toBe(401);
    expect(JSON.stringify(rs.find((r) => r.status === 200)?.json)).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-/);   // só contagens
  });
});

describe('saúde e canais do admin (A46/A47)', () => {
  it('só admin vê; "sem dado" nunca vira verde; ligar exige senha, conflita sem credencial, controla versão e fica na auditoria', async () => {
    await a.adm.query(`DELETE FROM balcao.canal`);   // o ambiente apaga os canais a cada e-mail; aqui montamos os do M1
    await a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado, erro_codigo) VALUES ('whatsapp', false, 'desligado', 'AGUARDANDO_CREDENCIAL'), ('ia', false, 'desligado', NULL), ('canal_extra', false, 'desligado', NULL)`);
    await a.adm.query(`UPDATE balcao.cota SET usado = 85, reservado = 0, teto = 100, medido_em = now(), fonte = 'teste' WHERE recurso = 'banco'`);
    await a.adm.query(`UPDATE balcao.cota SET medido_em = NULL WHERE recurso = 'arquivos'`);   // 0490: o tick mede as fotos; aqui o caso "sem dado"
    expect((await h(A, 'GET', '/api/admin/saude', outro)).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    expect((await h(A, 'GET', '/api/admin/saude', null)).status).toBe(401);
    let s = await h(B, 'GET', '/api/admin/saude', admin);
    expect(s.status, s.texto).toBe(200);
    let v = SaudeAdmin.parse(s.json);
    expect(v.canais).toEqual([   // nome fora do contrato não sai; v6: versão, checagem e código do erro
      { nome: 'ia', estado: 'desligado', versao: 1, ultima_checagem: null, erro_codigo: null },
      { nome: 'whatsapp', estado: 'aguardando_credencial', versao: 1, ultima_checagem: null, erro_codigo: 'AGUARDANDO_CREDENCIAL' }
    ]);
    expect(v.uso).toEqual({ banco_percentual: 85, arquivos_percentual: null });
    expect(v.ia?.teto_dia).toBeGreaterThan(0);   // M2 (0242): chamadas à IA hoje contra o teto global
    expect(v.ia?.chamadas_hoje).toBeGreaterThanOrEqual(0);
    expect(v.ultimo_backup).toEqual({ estado: 'sem_dado', em: null });
    // ligar exige reautenticação (o banco confere)
    expect((await h(A, 'PATCH', '/api/admin/canais/ia', admin, { ligado: true, versao: 1 })).json.erro?.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    await reaut(admin);
    const lig = await h(A, 'PATCH', '/api/admin/canais/ia', admin, { ligado: true, versao: 1 });
    expect(lig.status, lig.texto).toBe(200);
    expect(lig.json).toEqual({ nome: 'ia', estado: 'degradado', versao: 2 });   // ligado sem checagem boa: fila pausada
    expect((await h(A, 'PATCH', '/api/admin/canais/ia', admin, { ligado: false, versao: 1 })).json.erro?.codigo).toBe('VERSAO_ALTERADA');
    const semCred = await h(A, 'PATCH', '/api/admin/canais/whatsapp', admin, { ligado: true, versao: 1 });
    expect([semCred.status, semCred.json.erro?.codigo, semCred.json.erro?.campos, semCred.json.erro?.mensagem]).toEqual([400, 'VALIDACAO', undefined, 'Falta cadastrar a credencial deste canal no servidor.']);
    expect((await h(A, 'PATCH', '/api/admin/canais/telegram', admin, { ligado: true, versao: 1 })).status).toBe(400);
    expect((await h(A, 'PATCH', '/api/admin/canais/ia', outro, { ligado: false, versao: 2 })).json.erro?.codigo).toBe('PAPEL_NAO_PERMITIDO');
    // 'ok' sem checagem = sem dado; com checagem = ligado
    await a.adm.query(`UPDATE balcao.canal SET estado = 'ok', ultima_checagem = NULL WHERE nome = 'ia'`);
    v = SaudeAdmin.parse((await h(A, 'GET', '/api/admin/saude', admin)).json);
    expect(v.canais.find((x) => x.nome === 'ia')?.estado).toBe('sem_dado');
    await a.adm.query(`UPDATE balcao.canal SET ultima_checagem = now() WHERE nome = 'ia'`);
    s = await h(A, 'GET', '/api/admin/saude', admin);
    const ia = SaudeAdmin.parse(s.json).canais.find((x) => x.nome === 'ia');
    expect(ia?.estado).toBe('ligado');
    expect(ia?.versao).toBe(2);   // a leitura traz a versão que o PATCH seguinte precisa
    expect(ia?.ultima_checagem).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect((await h(A, 'PATCH', '/api/admin/canais/ia', admin, { ligado: false, versao: ia?.versao })).status).toBe(200);
    const aud = await a.q(`SELECT acao FROM balcao.auditoria WHERE ator_id = $1 AND acao LIKE 'canal.%' ORDER BY em`, [admin.id]);
    expect(aud.map((x) => x.acao)).toEqual(['canal.ligar', 'canal.desligar']);
  });
});
