import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/**
 * M3 (0300): alertas (Radar) no site e no WhatsApp, vínculo pelo código do site, robô (repetição, ritmo, SAIR, fila com tetos e espaço),
 * conferência antes do envio, retirada ao vender e exclusão da conta. Banco real; o relógio "anda" reescrevendo datas.
 */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const q = async <T extends pg.QueryResultRow = Record<string, any>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows; // eslint-disable-line @typescript-eslint/no-explicit-any
const n = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q<{ n: string }>(sql, p))[0]?.n);
async function rpcS(fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> {
  const r = await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
async function rpcI(fn: string, dados: unknown = {}): Promise<Resp> {
  const r = await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}

interface Conta { id: string; hash: string }
async function mkConta(): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', 'ativa')`, [id, sha(`e-${uniq()}`)]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', now())`, [hash, id]);
  return { id, hash };
}
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda 960 reis 1868 Imperio', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 125000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'Império', denominacao: '960 Réis', ano: 1868, material: 'Prata', conservacao: 'MBC' } };
async function fotoPrivada(c: Conta): Promise<string> {
  return (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1000, 800, 600, $2) RETURNING id`, [c.id, sha(`f-${uniq()}`)]))[0]!.id;
}
async function anuncio(c: Conta, extra: Record<string, unknown> = {}): Promise<{ id: string; numero: number }> {
  const r = await rpcS('anuncio_criar', c.hash, { ...DADOS, ...extra });
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  const e = await rpcS('anuncio_editar', c.hash, { id: r.corpo.id, versao: r.corpo.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: await fotoPrivada(c), papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: await fotoPrivada(c), papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, JSON.stringify(e.corpo)).toBe(200);
  const numero = Number((await q<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [r.corpo.id]))[0]!.numero);
  return { id: r.corpo.id as string, numero };
}
/** Aprovação "por SQL de administrador" (o gatilho dispara igual à moderação). */
const ativar = (id: string): Promise<unknown> => adm.query(`UPDATE balcao.anuncio SET estado = 'ativo', aprovado_em = now() WHERE id = $1`, [id]);
const numero = (): { numero_hmac: string; numero_cifra: string; numero_nonce: string; chave_versao: string } =>
  ({ numero_hmac: sha(`n-${uniq()}`), numero_cifra: crypto.randomBytes(20).toString('base64'), numero_nonce: crypto.randomBytes(12).toString('base64'), chave_versao: 'v1' });
const receber = (num: ReturnType<typeof numero>, sair = false, id = uniq()): Promise<Resp> => rpcI('robo_receber', { mensagem_id: id, ...num, sair });
async function prontoParaEnviar(): Promise<void> {
  await adm.query(`UPDATE balcao.canal SET ligado = true, estado = 'ok', erro_codigo = NULL, chip_confirmado_em = now() WHERE nome = 'whatsapp'`);
  await adm.query(`UPDATE balcao.wa_conexao SET estado = 'conectado'`);
  await adm.query(`UPDATE balcao.wa_envio SET estado = 'cancelado', reservado_ate = NULL, executor = NULL WHERE estado IN ('pendente','reservado')`);
  await adm.query(`DELETE FROM balcao.wa_envio WHERE estado = 'enviado'`);
}

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0300');
  const l = await abrirLogins(adm, banco, 'service_role', 4);
  bff = l.clientes;
  fecharBff = l.fechar;
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('0300: estrutura', () => {
  it('tabelas com RLS forçada, sem acesso da API; nenhuma coluna guarda telefone em claro nem o texto recebido', async () => {
    for (const t of ['wa_contato', 'wa_optin', 'wa_recebido', 'wa_sessao', 'wa_envio', 'wa_codigo', 'wa_codigo_falha', 'wa_conexao', 'alerta', 'alerta_entrega']) {
      const x = (await q(`SELECT c.relrowsecurity AS r, c.relforcerowsecurity AS f, has_table_privilege('service_role', c.oid, 'SELECT') AS sr FROM pg_class c WHERE c.oid = $1::regclass`, [`balcao.${t}`]))[0]!;
      expect(x).toEqual({ r: true, f: true, sr: false });
    }
    const cols = (await q<{ c: string }>(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = 'balcao' AND (table_name LIKE 'wa_%' OR table_name LIKE 'alerta%')`)).map((x) => x.c);
    expect(cols.filter((c) => /telefone|numero$|mensagem$|texto_recebido/.test(c))).toEqual([]);
    expect((await q<{ v: boolean }>(`SELECT interno.config_valida('wa_por_hora', '0') AS v`))[0]!.v).toBe(false);
    expect((await q(`SELECT valor FROM balcao.config WHERE chave IN ('wa_por_hora','wa_por_dia','wa_alertas_dia','wa_entrada_min','alertas_max_conta') ORDER BY chave`)).map((x) => x.valor)).toEqual([20, 5, 30, 250, 60]);
  });
});

describe('alertas no site (A79, A80, A81)', () => {
  it('cria por filtros, lista só os próprios, máximo 20, exclui; filtros fora da lista ou vazios = 400', async () => {
    const A = await mkConta(); const B = await mkConta();
    expect((await rpcS('alerta_criar', A.hash, { filtros: {}, canais: ['site'] })).status).toBe(400);
    expect((await rpcS('alerta_criar', A.hash, { filtros: { telefone: '11' }, canais: ['site'] })).status).toBe(400);
    expect((await rpcS('alerta_criar', A.hash, { filtros: { ano_min: 1900, ano_max: 1800 }, canais: ['site'] })).status).toBe(400);
    expect((await rpcS('alerta_criar', null, { filtros: { q: '960 reis' }, canais: ['site'] })).status).toBe(401);
    const a1 = await rpcS('alerta_criar', A.hash, { filtros: { q: '960 reis', ano_max: 1889 }, canais: ['site'] });
    expect(a1.status, JSON.stringify(a1.corpo)).toBe(201);
    expect(a1.corpo.resumo).toBe('"960 reis", até 1889');
    expect((await rpcS('alertas_listar', B.hash)).corpo.itens).toEqual([]);
    expect((await rpcS('alerta_excluir', B.hash, { id: a1.corpo.id })).status).toBe(404);
    for (let i = 0; i < 19; i++) expect((await rpcS('alerta_criar', A.hash, { filtros: { q: `peca ${i}` }, canais: ['site'] })).status).toBe(201);
    expect((await rpcS('alerta_criar', A.hash, { filtros: { q: 'vigesima primeira' }, canais: ['site'] })).status).toBe(429);
    expect((await rpcS('alerta_excluir', A.hash, { id: a1.corpo.id })).status).toBe(204);
    expect((await rpcS('alertas_listar', A.hash)).corpo.itens).toHaveLength(19);
    expect((await rpcS('alerta_criar', A.hash, { filtros: { q: 'whats' }, canais: ['whatsapp'] })).corpo.codigo).toBe('CONSENTIMENTO_NECESSARIO');
  });

  it('anúncio aprovado avisa no sino uma vez por alerta; não avisa o dono, quem não casa nem quem bloqueou', async () => {
    const V = await mkConta(); const C1 = await mkConta(); const C2 = await mkConta(); const C3 = await mkConta(); const C4 = await mkConta();
    await rpcS('alerta_criar', C1.hash, { filtros: { q: '960 reis', ano_min: 1822, ano_max: 1889 }, canais: ['site'] });
    await rpcS('alerta_criar', C2.hash, { filtros: { tipo: 'cedula' }, canais: ['site'] });
    await rpcS('alerta_criar', C3.hash, { filtros: { material: 'prata', preco_max: 200000 }, canais: ['site'] });
    await rpcS('alerta_criar', C4.hash, { filtros: { q: '960' }, canais: ['site'] });
    await rpcS('alerta_criar', V.hash, { filtros: { q: '960' }, canais: ['site'] });
    await adm.query(`INSERT INTO balcao.bloqueio (bloqueador_id, bloqueado_id) VALUES ($1, $2)`, [C4.id, V.id]);
    const a = await anuncio(V);
    await ativar(a.id);
    const avisos = async (c: Conta): Promise<number> => n(`SELECT count(*) AS n FROM balcao.notificacao WHERE conta_id = $1 AND tipo = 'alerta' AND alvo_id = $2`, [c.id, a.id]);
    expect([await avisos(C1), await avisos(C2), await avisos(C3), await avisos(C4), await avisos(V)]).toEqual([1, 0, 1, 0, 0]);
    // pausar e reativar não repete (uma vez por alerta)
    await adm.query(`UPDATE balcao.anuncio SET estado = 'pausado' WHERE id = $1`, [a.id]);
    await ativar(a.id);
    expect(await avisos(C1)).toBe(1);
    const lista = await rpcS('notificacoes_listar', C1.hash, {});
    expect(lista.corpo.itens[0].dados).toMatchObject({ codigo: `#NUM-${a.numero}`, preco: 'R$ 1.250,00' });
  });
});

describe('robô: entrada, SAIR, vínculo e alertas por WhatsApp (A65 a A75)', () => {
  it('mesma mensagem uma vez; mais de 30 por minuto descartadas; SAIR passa mesmo assim e confirma uma vez', async () => {
    const num = numero();
    const r1 = await receber(num, false, 'msg-fixa-1');
    expect(r1.corpo).toMatchObject({ situacao: 'nova', primeira: true, estado: 'inicio', conta: null });
    expect((await receber(num, false, 'msg-fixa-1')).corpo.situacao).toBe('repetida');
    for (let i = 0; i < 29; i++) expect((await receber(num)).status).toBe(200);
    expect((await receber(num)).status).toBe(202);
    const s = await receber(num, true);
    expect(s.corpo.situacao).toBe('sair');
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_envio WHERE numero_hmac = $1 AND tipo = 'confirmacao'`, [num.numero_hmac])).toBe(1);
    // depois do SAIR: responder não enfileira nada
    expect((await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['oi'] })).status).toBe(404);
  });

  it('vínculo: código do site vale 10 min e uma vez; errado 5x por hora trava; meus anúncios e vendido só da conta vinculada', async () => {
    const A = await mkConta(); const B = await mkConta();
    const num = numero(); const outro = numero();
    await receber(num); await receber(outro);
    const cod = await rpcS('whatsapp_codigo', A.hash);
    expect(cod.status, JSON.stringify(cod.corpo)).toBe(200);
    expect(cod.corpo.codigo).toMatch(/^\d{6}$/);
    expect((await rpcS('whatsapp_codigo', A.hash)).status).toBe(429);   // 1 por minuto
    expect((await rpcI('robo_meus', { numero_hmac: num.numero_hmac })).corpo.codigo).toBe('NAO_VINCULADO');
    const errado = cod.corpo.codigo === '000000' ? '000001' : '000000';
    expect((await rpcI('robo_vincular', { numero_hmac: num.numero_hmac, codigo: errado })).corpo.situacao).toBe('codigo_invalido');
    const v = await rpcI('robo_vincular', { numero_hmac: num.numero_hmac, codigo: cod.corpo.codigo });
    expect(v.corpo).toMatchObject({ situacao: 'vinculado', nome: 'Pessoa Ficticia' });
    expect((await rpcI('robo_vincular', { numero_hmac: outro.numero_hmac, codigo: cod.corpo.codigo })).corpo.situacao).toBe('codigo_invalido');
    for (let i = 0; i < 4; i++) await rpcI('robo_vincular', { numero_hmac: outro.numero_hmac, codigo: errado });
    expect((await rpcI('robo_vincular', { numero_hmac: outro.numero_hmac, codigo: errado })).status).toBe(429);
    expect((await rpcS('whatsapp_situacao', A.hash)).corpo).toMatchObject({ vinculado: true, alertas: false });
    const meu = await anuncio(A); const alheio = await anuncio(B);
    await ativar(meu.id); await ativar(alheio.id);
    const meus = await rpcI('robo_meus', { numero_hmac: num.numero_hmac });
    expect(meus.corpo.itens.map((x: { codigo: string }) => x.codigo)).toEqual([`#NUM-${meu.numero}`]);
    expect((await rpcI('robo_vendido', { numero_hmac: num.numero_hmac, numero: alheio.numero })).status).toBe(404);
    expect((await rpcI('robo_vendido', { numero_hmac: outro.numero_hmac, numero: meu.numero })).status).toBe(403);
    expect((await rpcI('robo_vendido', { numero_hmac: num.numero_hmac, numero: meu.numero })).status).toBe(200);
    expect((await q(`SELECT estado FROM balcao.anuncio WHERE id = $1`, [meu.id]))[0]!.estado).toBe('vendido');
    expect((await rpcS('whatsapp_desvincular', A.hash)).status).toBe(204);
    expect((await rpcS('whatsapp_situacao', A.hash)).corpo.vinculado).toBe(false);
  });

  it('alerta pelo WhatsApp só depois do SIM; anúncio casado entra na fila com SAIR no fim; vender cancela; SAIR desliga tudo', async () => {
    await prontoParaEnviar();
    const V = await mkConta();
    const num = numero();
    await receber(num);
    const al = await rpcI('robo_alerta', { numero_hmac: num.numero_hmac, filtros: { q: 'reis 1868' }, texto_versao: 'wa-2026-12-05' });
    expect(al.status, JSON.stringify(al.corpo)).toBe(201);
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_optin WHERE numero_hmac = $1 AND texto_versao = 'wa-2026-12-05' AND saida_em IS NULL`, [num.numero_hmac])).toBe(1);
    const a = await anuncio(V);
    await ativar(a.id);
    const fila = await q<{ texto: string; estado: string }>(`SELECT texto, estado FROM balcao.wa_envio WHERE numero_hmac = $1 AND tipo = 'alerta'`, [num.numero_hmac]);
    expect(fila).toHaveLength(1);
    expect(fila[0]!.texto).toMatch(/Para parar, responda SAIR$/);
    expect(fila[0]!.texto).toContain(`{site}/anuncio/NUM-${a.numero}`);
    expect(fila[0]!.texto).not.toMatch(/\d{8,}/);   // nenhum telefone
    await adm.query(`UPDATE balcao.anuncio SET estado = 'vendido', vendido_em = now() WHERE id = $1`, [a.id]);
    expect((await q(`SELECT estado FROM balcao.wa_envio WHERE numero_hmac = $1 AND tipo = 'alerta'`, [num.numero_hmac]))[0]!.estado).toBe('cancelado');
    await receber(num, true);
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_optin WHERE numero_hmac = $1 AND saida_em IS NULL`, [num.numero_hmac])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.alerta WHERE numero_hmac = $1 AND ativo`, [num.numero_hmac])).toBe(0);
    const b = await anuncio(V, { titulo: 'Outra moeda reis 1868' });
    await ativar(b.id);
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_envio WHERE numero_hmac = $1 AND tipo = 'alerta' AND estado = 'pendente'`, [num.numero_hmac])).toBe(0);
  });

  it('teto de 5 avisos por dia por número; o 6º fica de fora', async () => {
    await prontoParaEnviar();
    const V = await mkConta();
    const num = numero();
    await receber(num);
    await rpcI('robo_alerta', { numero_hmac: num.numero_hmac, filtros: { q: 'medalha olimpica' }, texto_versao: 'wa-2026-12-05' });
    for (let i = 0; i < 6; i++) await ativar((await anuncio(V, { titulo: `Medalha olimpica ${i}` })).id);
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_envio WHERE numero_hmac = $1 AND tipo = 'alerta'`, [num.numero_hmac])).toBe(5);
  });
});

describe('fila do robô (A67, A68, A71, A82, A84)', () => {
  it('sem chip confirmado, com canal desligado ou aparelho desconectado: nada sai', async () => {
    await prontoParaEnviar();
    const num = numero();
    await receber(num);
    await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['Olá'] });
    await adm.query(`UPDATE balcao.canal SET chip_confirmado_em = NULL WHERE nome = 'whatsapp'`);
    expect((await rpcI('robo_reservar', { executor: 'vm-1' })).corpo).toMatchObject({ job: null, motivo: 'chip_nao_confirmado' });
    await adm.query(`UPDATE balcao.canal SET chip_confirmado_em = now(), ligado = false WHERE nome = 'whatsapp'`);
    expect((await rpcI('robo_reservar', { executor: 'vm-1' })).corpo.motivo).toBe('canal_desligado');
    await adm.query(`UPDATE balcao.canal SET ligado = true WHERE nome = 'whatsapp'`);
    expect((await rpcI('robo_estado', { estado: 'desconectado' })).status).toBe(200);
    expect((await q(`SELECT estado, erro_codigo FROM balcao.canal WHERE nome = 'whatsapp'`))[0]).toEqual({ estado: 'degradado', erro_codigo: 'WHATSAPP_DESCONECTADO' });
    expect((await rpcI('robo_reservar', { executor: 'vm-1' })).corpo.motivo).toBe('desconectado');
    expect((await rpcI('robo_estado', { estado: 'conectado' })).status).toBe(200);
    const r = await rpcI('robo_reservar', { executor: 'vm-1' });
    expect(r.corpo.job).toMatchObject({ texto: 'Olá', numero_hmac: num.numero_hmac, chave_versao: 'v1' });
    // um por vez, e espaço depois do envio
    expect((await rpcI('robo_reservar', { executor: 'vm-2' })).corpo.motivo).toBe('ocupado');
    expect((await rpcI('robo_resultado', { id: r.corpo.job.id, executor: 'vm-2', resultado: 'enviado' })).status).toBe(409);
    expect((await rpcI('robo_resultado', { id: r.corpo.job.id, executor: 'vm-1', resultado: 'enviado' })).corpo.estado).toBe('enviado');
    expect((await rpcI('robo_resultado', { id: r.corpo.job.id, executor: 'vm-1', resultado: 'enviado' })).corpo.estado).toBe('enviado');   // repetir é inofensivo
    await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['Segunda'] });
    expect((await rpcI('robo_reservar', { executor: 'vm-1' })).corpo.motivo).toBe('espaco');
    // 0450/0451: só respostas na fila (a conversa que a pessoa começou): espaço de 1 a 3 s; 4 s depois já sai
    await adm.query(`UPDATE balcao.wa_envio SET enviado_em = now() - interval '4 seconds' WHERE estado = 'enviado'`);
    const seg = await rpcI('robo_reservar', { executor: 'vm-1' });
    expect(seg.corpo.job?.texto, JSON.stringify(seg.corpo)).toBe('Segunda');
    await rpcI('robo_resultado', { id: seg.corpo.job.id, executor: 'vm-1', resultado: 'enviado' });
    // com um alerta na fila, vale o espaço sorteado de 4 a 8 s para todos
    await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['Terceira'] });
    await adm.query(`UPDATE balcao.wa_envio SET tipo = 'alerta' WHERE estado = 'pendente'`);
    await adm.query(`UPDATE balcao.wa_envio SET enviado_em = now() - interval '3500 milliseconds' WHERE estado = 'enviado'`);
    expect((await rpcI('robo_reservar', { executor: 'vm-1' })).corpo.motivo).toBe('espaco');
  });

  it('falha: 3 tentativas com espera crescente e depois "falhou"; reserva vencida vira "incerto" e não volta', async () => {
    await prontoParaEnviar();
    const num = numero();
    await receber(num);
    await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['Teste de falha'] });
    for (let t = 1; t <= 3; t++) {
      await adm.query(`UPDATE balcao.wa_envio SET disponivel_em = now() - interval '1 second' WHERE numero_hmac = $1`, [num.numero_hmac]);
      const r = await rpcI('robo_reservar', { executor: 'vm-1' });
      expect(r.corpo.job?.texto, JSON.stringify(r.corpo)).toBe('Teste de falha');
      const f = await rpcI('robo_resultado', { id: r.corpo.job.id, executor: 'vm-1', resultado: 'falhou', codigo: 'TIMEOUT' });
      expect(f.corpo.estado).toBe(t < 3 ? 'pendente' : 'falhou');
    }
    await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['Reserva perdida'] });
    const r = await rpcI('robo_reservar', { executor: 'vm-1' });
    await adm.query(`UPDATE balcao.wa_envio SET reservado_ate = now() - interval '1 second' WHERE id = $1`, [r.corpo.job.id]);
    expect((await rpcI('robo_estado', { estado: 'conectado' })).status).toBe(200);
    expect((await q(`SELECT estado FROM balcao.wa_envio WHERE id = $1`, [r.corpo.job.id]))[0]!.estado).toBe('incerto');
  });

  it('teto por hora: com 60 enviados na última hora nada sai', async () => {
    await prontoParaEnviar();
    const num = numero();
    await receber(num);
    await adm.query(`INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto, estado, enviado_em) SELECT $1, 'resposta', 'x', 'enviado', now() - interval '30 minutes' FROM generate_series(1, 60)`, [num.numero_hmac]);
    await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['Acima do teto'] });
    expect((await rpcI('robo_reservar', { executor: 'vm-1' })).corpo.motivo).toBe('teto');
  });

  it('enquete conta 2 no teto do chip (0440): 30 respostas com opções na última hora já são 60 mensagens', async () => {
    expect((await q(`SELECT interno.wa_peso('Oi\n\n⟦A|B⟧') AS a, interno.wa_peso('Oi ⟦A') AS b, interno.wa_peso(NULL) AS c`))[0]).toEqual({ a: 2, b: 1, c: 1 });
    await prontoParaEnviar();
    const num = numero();
    await receber(num);
    await adm.query(`INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto, estado, enviado_em) SELECT $1, 'resposta', E'x\\n\\n⟦A|B⟧', 'enviado', now() - interval '30 minutes' FROM generate_series(1, 30)`, [num.numero_hmac]);
    expect((await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['Acima do teto'] })).corpo.enfileiradas).toBe(0);
    expect((await rpcI('robo_reservar', { executor: 'vm-1' })).corpo.motivo).toBe('teto');
  });

  it('QR só para admin com senha confirmada, vence em 60 s e some ao conectar (A83)', async () => {
    const Adm = await mkConta(); const Comum = await mkConta();
    await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [Adm.id]);
    expect((await rpcI('robo_estado', { estado: 'aguardando_qr', qr: '2@QR-de-teste-ficticio' })).status).toBe(200);
    expect((await rpcS('whatsapp_admin', Comum.hash, { qr: true })).status).toBe(403);
    const v = await rpcS('whatsapp_admin', Adm.hash, { qr: true });
    expect(v.corpo).toMatchObject({ conexao: 'aguardando_qr', qr: '2@QR-de-teste-ficticio' });
    expect((await rpcS('whatsapp_admin', Adm.hash, {})).corpo.qr).toBeNull();
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'whatsapp.qr_ver'`)).toBe(1);
    await rpcI('robo_estado', { estado: 'conectado' });
    expect((await rpcS('whatsapp_admin', Adm.hash, { qr: true })).corpo.qr).toBeNull();
    expect((await rpcS('whatsapp_chip', Adm.hash, { confirmacao: true })).status).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.auditoria WHERE acao = 'whatsapp.chip_confirmado'`)).toBe(1);
  });
});

describe('abuso por um número só (cota do chip)', () => {
  it('SAIR repetido gera uma confirmação só; respostas substituem a pendente e param em 60 por hora (0440); 30 erros de código por hora no total', async () => {
    await prontoParaEnviar();
    const num = numero();
    await receber(num);
    for (let i = 0; i < 3; i++) expect((await receber(num, true)).corpo.situacao).toBe('sair');
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_envio WHERE numero_hmac = $1 AND tipo = 'confirmacao'`, [num.numero_hmac])).toBe(1);
    // Volta (OI) e conversa: a resposta nova substitui a que não saiu.
    await receber(num);
    await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['a'] });
    await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['b'] });
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_envio WHERE numero_hmac = $1 AND tipo = 'resposta' AND estado = 'pendente'`, [num.numero_hmac])).toBe(1);
    // 60 já enviadas na última hora (0440; antes 20): a próxima não entra.
    await adm.query(`UPDATE balcao.wa_envio SET estado = 'enviado', enviado_em = now() - interval '2 hours' WHERE numero_hmac = $1 AND tipo = 'resposta'`, [num.numero_hmac]);
    for (let i = 0; i < 60; i++) await adm.query(`INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto, estado, enviado_em) VALUES ($1, 'resposta', 'x', 'enviado', now() - interval '2 hours')`, [num.numero_hmac]);
    expect((await rpcI('robo_responder', { numero_hmac: num.numero_hmac, estado: 'menu', contexto: {}, textos: ['c'] })).corpo.enfileiradas).toBe(0);
    // Teto geral de palpites: 30 erros na última hora bloqueiam até números novos.
    for (let i = 0; i < 30; i++) await adm.query(`INSERT INTO balcao.wa_codigo_falha (numero_hmac) VALUES ($1)`, [sha(`f-${uniq()}`)]);
    const novo = numero();
    await receber(novo);
    expect((await rpcI('robo_vincular', { numero_hmac: novo.numero_hmac, codigo: '123456' })).status).toBe(429);
    await adm.query(`DELETE FROM balcao.wa_codigo_falha`);
  });
});

describe('exclusão da conta', () => {
  it('conta anonimizada leva alertas, vínculo, opt-in e fila do número', async () => {
    const A = await mkConta();
    const num = numero();
    await receber(num);
    const cod = await rpcS('whatsapp_codigo', A.hash);
    await rpcI('robo_vincular', { numero_hmac: num.numero_hmac, codigo: cod.corpo.codigo });
    await rpcI('robo_alerta', { numero_hmac: num.numero_hmac, filtros: { q: 'algo raro' }, texto_versao: 'wa-2026-12-05' });
    await adm.query(`UPDATE balcao.conta SET estado = 'excluindo', nome = NULL, uf = NULL, cidade = NULL WHERE id = $1`, [A.id]);
    expect(await n(`SELECT count(*) AS n FROM balcao.alerta WHERE conta_id = $1`, [A.id])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_contato WHERE numero_hmac = $1`, [num.numero_hmac])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.wa_optin WHERE numero_hmac = $1`, [num.numero_hmac])).toBe(0);
  });
});
