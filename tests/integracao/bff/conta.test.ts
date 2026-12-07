import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarAuthSimulado } from '../../../apps/bff/src/auth-simulado.ts';
import { mascararEmail, mascararTelefone } from '../../../apps/bff/src/rotas-contas.ts';
import {
  ERRADA, SENHA, cookieDe, criarConta, entrar, flags, http, montarAmbiente, novoEmail, novoIp, registro, sha,
  type Ambiente, type Bff, type Resp
} from './ambiente.ts';

/** L2B1c: conta, contato cifrado, consentimentos, textos, troca de e-mail, limite do confirmar e canal degradado (HTTP real, banco real). */
let a: Ambiente;
let A: Bff;
let B: Bff;

beforeAll(async () => {
  a = await montarAmbiente();
  A = await a.criarBff();
  B = await a.criarBff();
}, 120_000);
afterAll(async () => {
  flags.canalReal = false;
  await a?.encerrar();
});

interface Sessao { email: string; id: string; cookie: string; csrf: string }
async function pessoa(bff: Bff = A): Promise<Sessao> {
  const c = await criarConta(a, bff);
  const e = await entrar(bff, c.email);
  expect(e.r.status).toBe(200);
  return { email: c.email, id: c.id, cookie: e.cookie, csrf: e.csrf };
}
async function reaut(s: Sessao, bff: Bff = A): Promise<void> {
  const r = await http(bff.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA } });
  expect(r.status).toBe(200);
  s.cookie = cookieDe(r) as string;
  s.csrf = r.json.csrf as string;
}
const get = (s: Sessao | null, caminho: string, bff: Bff = A): Promise<Resp> => http(bff.url, 'GET', caminho, { cookie: s?.cookie ?? null });
const envia = (s: Sessao | null, metodo: string, caminho: string, corpo?: unknown, bff: Bff = A): Promise<Resp> =>
  http(bff.url, metodo, caminho, { cookie: s?.cookie ?? null, csrf: s?.csrf, ...(corpo === undefined ? {} : { corpo }) });
const TEL = '+5511987654321';

describe('textos legais (público)', () => {
  it('GET /textos/:tipo devolve a versão vigente (termos 2026-12-06 da 0420, privacidade 2026-12-05 da 0220), com o texto completo; tipo sem texto = 404; sem login', async () => {
    for (const [tipo, titulo, versao] of [['termos', 'Termos de uso', '2026-12-06'], ['privacidade', 'Política de privacidade', '2026-12-05']]) {
      const r = await get(null, `/api/textos/${tipo}`);
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ tipo, versao, vigente_desde: versao, titulo });
      if (tipo === 'termos') expect(r.json.conteudo).toMatch(/aparece no site assim que você o publica/);
      expect(r.json.conteudo).toMatch(/^## 1\. /m);
      expect(r.json.conteudo).not.toMatch(/RASCUNHO/);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
    expect((await get(null, '/api/textos/regras')).status).toBe(404);
    expect((await get(null, '/api/textos/qualquer')).status).toBe(404);
  });
  it('versão vigente que o BFF não conhece = 503 (falha fechada, nunca um texto de outra versão)', async () => {
    await a.adm.query(`INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256) VALUES ('termos', 'v-sem-texto', now() - interval '1 hour', $1)`, [sha('x')]);
    try {
      expect((await get(null, '/api/textos/termos')).status).toBe(503);
    } finally {
      await a.adm.query(`DELETE FROM balcao.texto_legal WHERE versao = 'v-sem-texto'`);
    }
    expect((await get(null, '/api/textos/termos')).status).toBe(200);
  });
});

describe('GET e PATCH /conta', () => {
  it('lê a própria conta com e-mail e sem telefone; PATCH muda nome, UF e cidade (também visto pela outra instância)', async () => {
    const s = await pessoa();
    const r = await get(s, '/api/conta');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: s.id, email: s.email, uf: 'SP', cidade: null, contato: null, suspensao: null, estado: 'ativa' });
    const p = await envia(s, 'PATCH', '/api/conta', { nome: 'Maria Souza', uf: 'MG', cidade: 'Uberlândia' });
    expect(p.status).toBe(200);
    expect(p.json).toMatchObject({ nome: 'Maria Souza', uf: 'MG', cidade: 'Uberlândia' });
    expect((await get(s, '/api/conta', B)).json).toMatchObject({ nome: 'Maria Souza', cidade: 'Uberlândia' });
    expect((await envia(s, 'PATCH', '/api/conta', { cidade: null })).json.cidade).toBeNull();
  });
  it('texto proibido (telefone, link, e-mail) em nome ou cidade é recusado e nada muda; campo fora do contrato, corpo vazio e sem CSRF também', async () => {
    const s = await pessoa();
    for (const corpo of [{ nome: 'Ligue 11 98765-4321' }, { cidade: 'whatsapp 11987654321' }, { nome: 'veja https://exemplo.com' }, { cidade: 'a@b.com' }, { nome: 'Ok Nome', email: 'x@y.invalid' }, {}, { uf: 'XX' }, { nome: 'A' }]) {
      const r = await envia(s, 'PATCH', '/api/conta', corpo);
      expect(r.status, JSON.stringify(corpo)).toBe(400);
      expect(r.json.erro.codigo).toBe('VALIDACAO');
    }
    expect((await get(s, '/api/conta')).json.nome).toBe('Pessoa Ficticia');
    expect((await http(A.url, 'PATCH', '/api/conta', { cookie: s.cookie, corpo: { nome: 'Sem Csrf' } })).status).toBe(403);
    expect((await envia(null, 'PATCH', '/api/conta', { nome: 'Sem Login' })).status).toBe(401);
    expect((await get(null, '/api/conta')).status).toBe(401);
  });
  it('conta banida lê, mas não edita; suspensa edita', async () => {
    const b = await pessoa();
    const sus = await pessoa();
    await a.adm.query(`UPDATE balcao.conta SET estado = 'banida' WHERE id = $1`, [b.id]);
    await a.adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [sus.id]);
    expect((await get(b, '/api/conta')).status).toBe(200);
    expect((await envia(b, 'PATCH', '/api/conta', { nome: 'Banida Nova' })).json.erro.codigo).toBe('CONTA_BANIDA');
    expect((await envia(sus, 'PATCH', '/api/conta', { nome: 'Suspensa Nova' })).status).toBe(200);
  });
});

describe('consentimentos', () => {
  it('a conclusão do cadastro gravou termos e privacidade (versão e data); revogar e aceitar entram no histórico; repetir não duplica', async () => {
    const s = await pessoa();
    const h = await get(s, '/api/conta/consentimentos');
    expect(h.status).toBe(200);
    expect(h.json.itens.map((x: { tipo: string; versao: string; acao: string }) => `${x.tipo}:${x.versao}:${x.acao}`).sort()).toEqual(['privacidade:2026-12-05:aceitou', 'termos:2026-12-06:aceitou']);
    expect(h.json.itens[0].em).toMatch(/^\d{4}-\d\d-\d\dT/);
    const rev = await envia(s, 'POST', '/api/conta/consentimentos', { tipo: 'privacidade', versao: '2026-12-05', acao: 'revogou' });
    expect(rev.status).toBe(201);
    expect(rev.json.itens[0]).toMatchObject({ tipo: 'privacidade', acao: 'revogou' });
    expect(rev.json.itens).toHaveLength(3);
    expect((await envia(s, 'POST', '/api/conta/consentimentos', { tipo: 'privacidade', versao: '2026-12-05', acao: 'revogou' })).json.itens).toHaveLength(3);
    expect((await envia(s, 'POST', '/api/conta/consentimentos', { tipo: 'privacidade', versao: '2026-12-05', acao: 'aceitou' })).json.itens).toHaveLength(4);
    expect((await get(s, '/api/conta')).json.estado).toBe('ativa'); // revogar não apaga a conta
    expect((await envia(s, 'POST', '/api/conta/consentimentos', { tipo: 'termos', versao: 'velha', acao: 'aceitou' })).status).toBe(400);
    expect((await envia(s, 'POST', '/api/conta/consentimentos', { tipo: 'x', versao: '2026-12-05', acao: 'aceitou' })).status).toBe(400);
    expect((await get(null, '/api/conta/consentimentos')).status).toBe(401);
    expect((await get(s, '/api/conta/consentimentos?telefone=1')).status).toBe(400);
  });
});

describe('contato (telefone cifrado)', () => {
  it('exige reautenticação; grava cifrado; contato mascarado em ContaPropria; nenhum telefone em claro no banco nem nas respostas', async () => {
    const s = await pessoa();
    const sem = await envia(s, 'PUT', '/api/conta/contato', { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' });
    expect(sem.status).toBe(403);
    expect(sem.json.erro.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.contato WHERE conta_id = $1`, [s.id]))[0]?.n)).toBe(0);
    await reaut(s);
    const ok = await envia(s, 'PUT', '/api/conta/contato', { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ tipo: 'telefone', mascarado: '+55 ******* 4321' });
    expect(mascararTelefone(TEL)).toBe('+55 ******* 4321');
    const c = await get(s, '/api/conta', B);
    expect(c.json.contato).toEqual({ tipo: 'telefone', mascarado: '+55 ******* 4321' });
    expect(c.texto).not.toContain('98765');
    const linha = (await a.q<{ cifra: Buffer; hmac: string }>(`SELECT cifra, telefone_hmac AS hmac FROM balcao.contato WHERE conta_id = $1`, [s.id]))[0];
    expect(linha?.cifra.includes(Buffer.from('987654321'))).toBe(false);
    expect(linha?.hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(linha?.hmac).not.toBe(sha(`telefone-v1:${TEL}`)); // HMAC com chave própria, não hash simples
    for (const t of (await a.q<{ t: string }>(`SELECT relname AS t FROM pg_class WHERE relnamespace = 'balcao'::regnamespace AND relkind = 'r'`)).map((x) => x.t)) {
      expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.${t} x WHERE x::text LIKE '%987654321%'`))[0]?.n), t).toBe(0);
    }
    expect(registro.some((r) => r.texto.includes('987654321') && r.texto.includes('mascarado') === false && !r.texto.includes('******'))).toBe(false);
    // trocar o telefone também exige reautenticação válida; remover apaga e revoga o consentimento
    expect((await envia(s, 'DELETE', '/api/conta/contato')).status).toBe(204);
    expect((await get(s, '/api/conta')).json.contato).toBeNull();
    const h = await get(s, '/api/conta/consentimentos');
    expect(h.json.itens[0]).toMatchObject({ tipo: 'contato', acao: 'revogou' });
  });
  it('C1: contato por e-mail grava cifrado (AAD do tipo), mostra mascarado só ao dono e troca de tipo sobrescreve', async () => {
    const s = await pessoa();
    await reaut(s);
    const EM = 'Vendas.Moedas@Exemplo.com.br';
    const ok = await envia(s, 'PUT', '/api/conta/contato', { tipo: 'email', email: EM, consentimento_versao: '2026-12-05' });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ tipo: 'email', mascarado: 've***@exemplo.com.br' });
    expect(mascararEmail('a@b.com')).toBe('a***@b.com');
    const c = await get(s, '/api/conta', B);
    expect(c.json.contato).toEqual({ tipo: 'email', mascarado: 've***@exemplo.com.br' });
    expect(c.texto.toLowerCase()).not.toContain('vendas.moedas');
    const linha = (await a.q<{ tipo: string; cifra: Buffer }>(`SELECT tipo, cifra FROM balcao.contato WHERE conta_id = $1`, [s.id]))[0];
    expect(linha?.tipo).toBe('email');
    expect(linha?.cifra.includes(Buffer.from('vendas'))).toBe(false);
    for (const t of (await a.q<{ t: string }>(`SELECT relname AS t FROM pg_class WHERE relnamespace = 'balcao'::regnamespace AND relkind = 'r'`)).map((x) => x.t)) {
      expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.${t} x WHERE lower(x::text) LIKE '%vendas.moedas%'`))[0]?.n), t).toBe(0);
    }
    expect(registro.some((r) => r.texto.toLowerCase().includes('vendas.moedas'))).toBe(false);
    const tel = await envia(s, 'PUT', '/api/conta/contato', { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' });
    expect(tel.json).toEqual({ tipo: 'telefone', mascarado: '+55 ******* 4321' });
    expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.contato WHERE conta_id = $1`, [s.id]))[0]?.n)).toBe(1);
  });
  it('entrada inválida (não E.164, campo extra, sem versão) e remoção sem reautenticar são recusadas; sem CSRF 403', async () => {
    const s = await pessoa();
    await reaut(s);
    const T = 'telefone' as const;
    for (const corpo of [{ tipo: T, telefone: '11987654321', consentimento_versao: '2026-12-05' }, { tipo: T, telefone: '+0123', consentimento_versao: '2026-12-05' }, { tipo: T, telefone: TEL },
      { tipo: T, telefone: TEL, consentimento_versao: '2026-12-05', extra: 1 }, { tipo: T, telefone: '+55 11 98765-4321', consentimento_versao: '2026-12-05' },
      { telefone: TEL, consentimento_versao: '2026-12-05' }, { tipo: 'whatsapp', telefone: TEL, consentimento_versao: '2026-12-05' }, { tipo: 'email', telefone: TEL, consentimento_versao: '2026-12-05' },
      { tipo: 'email', email: 'sem-arroba', consentimento_versao: '2026-12-05' }, { tipo: 'email', email: `${'a'.repeat(250)}@x.com`, consentimento_versao: '2026-12-05' },
      { tipo: 'telefone', email: 'vendas@exemplo.com.br', consentimento_versao: '2026-12-05' }]) {
      expect((await envia(s, 'PUT', '/api/conta/contato', corpo)).status, JSON.stringify(corpo)).toBe(400);
    }
    expect((await http(A.url, 'PUT', '/api/conta/contato', { cookie: s.cookie, corpo: { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' } })).status).toBe(403);
    const o = await pessoa();
    expect((await envia(o, 'DELETE', '/api/conta/contato')).json.erro.codigo).toBe('REAUTENTICACAO_NECESSARIA');
  });
  it('sem as chaves de contato no ambiente, as rotas de telefone respondem 503 e o resto da conta segue', async () => {
    const env = { CONTATO_CHAVES: undefined, TELEFONE_HMAC_CHAVES: undefined } as Record<string, unknown>;
    const C = await a.criarBff({ env });
    const e = await entrar(C, (await criarConta(a, C)).email);
    const s = { email: '', id: '', cookie: e.cookie, csrf: e.csrf };
    expect((await get(s, '/api/conta', C)).status).toBe(200);
    await reaut(s, C);
    expect((await envia(s, 'PUT', '/api/conta/contato', { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' }, C)).status).toBe(503);
  });
  it('chave de contato igual à do e-mail deixa a configuração inválida (503 em tudo)', async () => {
    const env = { ...a.env, CONTATO_CHAVES: a.env.EMAIL_CIFRA_CHAVES } as Record<string, unknown>;
    const C = await a.criarBff({ env });
    expect((await get(null, '/api/saude', C)).status).toBe(503);
  });
});

describe('A38: nenhuma rota aceita telefone como parâmetro de consulta', () => {
  it('telefone, tel, phone, whatsapp ou numero na consulta de qualquer rota = 400; nenhuma lista por número', async () => {
    const s = await pessoa();
    for (const rota of ['/api/conta', '/api/conta/consentimentos', '/api/sessao', '/api/saude', '/api/textos/termos', '/api/anuncios', '/api/qualquer']) {
      for (const p of ['telefone', 'tel', 'phone', 'whatsapp', 'numero']) {
        const r = await get(s, `${rota}?${p}=%2B5511987654321`);
        expect(r.status, `${rota}?${p}`).toBe(400);
        expect(r.texto).not.toContain('987654321');
      }
    }
    expect((await get(s, '/api/conta')).status).toBe(200);
  });
});

describe('troca de e-mail', () => {
  it('reautenticação, confirmação no endereço NOVO pelo Auth, HMAC e e-mail cifrado atualizados; o antigo não entra mais; o link vale uma vez', async () => {
    const s = await pessoa();
    const novo = novoEmail();
    const sem = await envia(s, 'POST', '/api/conta/email', { novo_email: novo, senha: SENHA });
    expect(sem.status).toBe(403);
    expect(sem.json.erro.codigo).toBe('REAUTENTICACAO_NECESSARIA');
    expect((await a.caixa()).some((m) => m.para === novo)).toBe(false);
    await reaut(s);
    const ped = await envia(s, 'POST', '/api/conta/email', { novo_email: novo, senha: SENHA });
    expect(ped.status).toBe(202);
    expect(ped.json).toEqual({ aceito: true });
    const link = (await a.caixa()).filter((m) => m.para === novo).pop()?.link ?? '';
    expect(link).toMatch(/tipo=troca_email/);
    const th = /th=([^&]+)/.exec(link)?.[1] ?? '';
    // antes de confirmar, nada mudou
    expect((await get(s, '/api/conta')).json.email).not.toBe(novo);
    // o link de troca não vale como recuperação nem como convite
    expect((await http(A.url, 'POST', '/api/auth/confirmar', { ip: novoIp(), corpo: { token_hash: th, tipo: 'recuperacao' } })).status).toBe(400);
    const conf = await http(B.url, 'POST', '/api/auth/confirmar', { ip: novoIp(), corpo: { token_hash: th, tipo: 'troca_email' } });
    expect(conf.status).toBe(200);
    expect(cookieDe(conf)).toBeNull(); // nenhuma sessão restrita
    expect(conf.json).toEqual({ escopo: 'troca_email', confirmado: true }); // contrato v2: saída própria e neutra
    expect((await get(s, '/api/conta')).json.email).toBe(novo);
    expect((await a.q<{ email_hmac: string }>(`SELECT email_hmac FROM balcao.conta WHERE id = $1`, [s.id]))[0]?.email_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect((await entrar(A, s.email)).r.status).toBe(401); // e-mail antigo
    expect((await entrar(A, novo)).r.status).toBe(200);
    expect((await http(A.url, 'POST', '/api/auth/confirmar', { ip: novoIp(), corpo: { token_hash: th, tipo: 'troca_email' } })).status).toBe(400);
    // e-mail antigo livre para novo cadastro: recuperar não envia mais nada para ele
    const antes = (await a.caixa()).length;
    expect((await http(A.url, 'POST', '/api/auth/recuperar', { ip: novoIp(), corpo: { email: s.email } })).status).toBe(202);
    expect((await a.caixa()).length).toBe(antes);
    // em claro, o e-mail novo não está em nenhuma tabela
    for (const t of ['conta', 'troca_email', 'conta_email', 'sessao', 'limite_evento', 'email_evento']) {
      expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.${t} x WHERE x::text LIKE $1`, [`%${novo.split('@')[0]}%`]))[0]?.n), t).toBe(0);
    }
  });
  it('resposta neutra: endereço já usado por outra conta, igual ao atual e livre dão o mesmo 202; só o livre manda e-mail; sem reautenticação nada acontece', async () => {
    const s = await pessoa();
    const outra = await criarConta(a, A);
    await reaut(s);
    const enviosAntes = (await a.caixa()).length;
    const r1 = await envia(s, 'POST', '/api/conta/email', { novo_email: outra.email, senha: SENHA });
    const r2 = await envia(s, 'POST', '/api/conta/email', { novo_email: s.email, senha: SENHA });
    expect([r1.status, r2.status]).toEqual([202, 202]);
    expect(r1.json).toEqual(r2.json);
    expect((await a.caixa()).length).toBe(enviosAntes);
    expect((await envia(s, 'POST', '/api/conta/email', { novo_email: 'invalido', senha: SENHA })).status).toBe(400);
    expect((await envia(s, 'POST', '/api/conta/email', { novo_email: novoEmail(), senha: SENHA, extra: 1 })).status).toBe(400);
    expect((await envia(null, 'POST', '/api/conta/email', { novo_email: novoEmail(), senha: SENHA })).status).toBe(401);
  });
  it('troca reserva 2 vagas de e-mail e respeita os limites (3 por destinatário): o 2º pedido para o mesmo endereço dá 429', async () => {
    const s = await pessoa();
    await reaut(s);
    const novo = novoEmail();
    expect((await envia(s, 'POST', '/api/conta/email', { novo_email: novo, senha: SENHA })).status).toBe(202);
    const r = await envia(s, 'POST', '/api/conta/email', { novo_email: novo, senha: SENHA });
    expect(r.status).toBe(429);
    expect(r.json.erro.codigo).toBe('LIMITE_ATINGIDO');
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
  });
  it('senha errada na troca: 401 CREDENCIAL_INVALIDA igual com endereço livre ou já usado, sem e-mail, sem vaga e o canal continua aberto', async () => {
    flags.canalReal = true;
    try {
      const s = await pessoa();
      const outra = await pessoa();
      await reaut(s);
      const antes = (await a.caixa()).length;
      const livre = await envia(s, 'POST', '/api/conta/email', { novo_email: novoEmail(), senha: ERRADA });
      const usado = await envia(s, 'POST', '/api/conta/email', { novo_email: outra.email, senha: ERRADA });
      expect([livre.status, livre.json.erro?.codigo]).toEqual([401, 'CREDENCIAL_INVALIDA']);
      expect([usado.status, usado.json.erro?.codigo]).toEqual([401, 'CREDENCIAL_INVALIDA']);
      expect((await a.caixa()).length).toBe(antes);
      expect(await a.q(`SELECT estado FROM balcao.canal WHERE nome = 'email' AND estado = 'degradado'`)).toHaveLength(0);
      // a senha certa logo depois ainda funciona (as vagas de e-mail não foram gastas pela senha errada)
      expect((await envia(s, 'POST', '/api/conta/email', { novo_email: novoEmail(), senha: SENHA })).status).toBe(202);
    } finally {
      flags.canalReal = false;
      await a.adm.query('DELETE FROM balcao.canal');
    }
  });
  it('senha errada repetida na troca cai no limite de tentativas da reautenticação (429)', async () => {
    const s = await pessoa();
    await reaut(s);
    const st: number[] = [];
    for (let i = 0; i < 12; i++) st.push((await envia(s, 'POST', '/api/conta/email', { novo_email: novoEmail(), senha: ERRADA })).status);
    expect(st).toContain(429);
    expect(st.slice(0, st.indexOf(429)).every((x) => x === 401)).toBe(true);
  });
  it('falha do envio pelo Auth: 503 EMAIL_INDISPONIVEL e o canal fica degradado', async () => {
    flags.canalReal = true;
    try {
      const falho = await a.criarBff({ auth: { ...criarAuthSimulado(a.auth.url), trocarEmail: async () => false } });
      const s = await pessoa();
      await reaut(s);
      const r = await envia(s, 'POST', '/api/conta/email', { novo_email: novoEmail(), senha: SENHA }, falho);
      expect(r.status).toBe(503);
      expect(r.json.erro.codigo).toBe('EMAIL_INDISPONIVEL');
      expect((await a.q<{ estado: string }>(`SELECT estado FROM balcao.canal WHERE nome = 'email'`))[0]?.estado).toBe('degradado');
    } finally {
      flags.canalReal = false;
      await a.adm.query('DELETE FROM balcao.canal');
    }
  });
});

describe('limite do POST /auth/confirmar: 10 por 15 min por IP', () => {
  it('o 11º recebe 429 com Retry-After (link inválido conta); outro IP segue; a janela vence com o tempo', async () => {
    const ip = novoIp();
    const tent = (i: string): Promise<Resp> => http(A.url, 'POST', '/api/auth/confirmar', { ip: i, corpo: { token_hash: `th-invalido-${sha(i).slice(0, 20)}`, tipo: 'convite' } });
    for (let i = 0; i < 10; i++) expect((await tent(ip)).status, `#${i + 1}`).toBe(400);
    const r = await tent(ip);
    expect(r.status).toBe(429);
    expect(r.json.erro.codigo).toBe('LIMITE_ATINGIDO');
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(r.json.erro.tentar_em).toMatch(/^\d{4}-/);
    expect((await http(B.url, 'POST', '/api/auth/confirmar', { ip, corpo: { token_hash: `th-invalido-${sha(ip).slice(0, 20)}`, tipo: 'convite' } })).status).toBe(429); // a outra instância vê o mesmo limite
    expect((await tent(novoIp())).status).toBe(400);
    await a.envelhecer('16 minutes');
    expect((await tent(ip)).status).toBe(400);
  });
  it('negativo: com o limite desligado no banco (variante só no teste), o 11º passaria e o teste acima falharia', async () => {
    await a.config('confirmar_limite_ip', 1000);
    try {
      const ip = novoIp();
      const rs: number[] = [];
      for (let i = 0; i < 11; i++) rs.push((await http(A.url, 'POST', '/api/auth/confirmar', { ip, corpo: { token_hash: `th-invalido-${i}-aaaaaaaaaaaa`, tipo: 'convite' } })).status);
      expect(rs.every((x) => x === 400)).toBe(true);
    } finally {
      await a.config('confirmar_limite_ip', 10);
    }
  });
});

describe('canal de e-mail degradado', () => {
  it('SMTP simulado falhando no cadastro: 503 igual, canal degradado (estado visível), novos pedidos recusados sem reservar; passado o prazo volta; sucesso fecha', async () => {
    flags.canalReal = true;
    try {
      const falho = await a.criarBff({ auth: { ...criarAuthSimulado(a.auth.url), convidar: async () => null } });
      const corpo = () => ({ email: novoEmail(), nome: 'Pessoa Ficticia', uf: 'SP', aceites: { termos: '2026-12-06', privacidade: '2026-12-05' }, maioridade: true });
      const r1 = await http(falho.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpo() });
      expect(r1.status).toBe(503);
      expect(r1.json.erro.codigo).toBe('EMAIL_INDISPONIVEL');
      const canal = (await a.q<{ estado: string; falhas: number; erro_codigo: string; aberto_ate: Date }>(`SELECT * FROM balcao.canal WHERE nome = 'email'`))[0];
      expect([canal?.estado, canal?.falhas, canal?.erro_codigo]).toEqual(['degradado', 1, 'FALHA_ENVIO']);
      expect((canal?.aberto_ate.getTime() ?? 0) - Date.now()).toBeGreaterThan(200_000);
      // BFF sadio: o canal aberto recusa antes de qualquer envio (mesmo 503 para cadastro e recuperação)
      const eventos = Number((await a.q<{ n: string }>('SELECT count(*) AS n FROM balcao.email_evento'))[0]?.n);
      const r2 = await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpo() });
      const r3 = await http(A.url, 'POST', '/api/auth/recuperar', { ip: novoIp(), corpo: { email: novoEmail() } });
      expect([r2.status, r3.status]).toEqual([503, 503]);
      expect(r2.json.erro.codigo).toBe('EMAIL_INDISPONIVEL');
      expect(Number((await a.q<{ n: string }>('SELECT count(*) AS n FROM balcao.email_evento'))[0]?.n)).toBe(eventos);
      await a.adm.query(`UPDATE balcao.canal SET aberto_ate = now() - interval '1 second'`);
      expect((await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpo() })).status).toBe(202);
      expect((await a.q<{ estado: string; falhas: number }>(`SELECT estado, falhas FROM balcao.canal WHERE nome = 'email'`))[0]).toEqual({ estado: 'ok', falhas: 0 });
    } finally {
      flags.canalReal = false;
      await a.adm.query('DELETE FROM balcao.canal');
    }
  });
  it('recuperar: falha do envio de conta existente nunca muda o 202, mas marca o canal; e-mail desconhecido não diz nada sobre o canal', async () => {
    flags.canalReal = true;
    try {
      const falho = await a.criarBff({ auth: { ...criarAuthSimulado(a.auth.url), recuperar: async () => false } });
      const c = await criarConta(a, A);
      expect((await http(falho.url, 'POST', '/api/auth/recuperar', { ip: novoIp(), corpo: { email: novoEmail() } })).status).toBe(202);
      expect(Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.canal WHERE estado = 'degradado'`))[0]?.n)).toBe(0);
      expect((await http(falho.url, 'POST', '/api/auth/recuperar', { ip: novoIp(), corpo: { email: c.email } })).status).toBe(202);
      expect((await a.q<{ estado: string }>(`SELECT estado FROM balcao.canal WHERE nome = 'email'`))[0]?.estado).toBe('degradado');
    } finally {
      flags.canalReal = false;
      await a.adm.query('DELETE FROM balcao.canal');
    }
  });
});

describe('recuperar x canal degradado: a resposta nunca depende do tipo da conta', () => {
  const embaralhar = <T,>(l: T[]): T[] => l.map((x) => [Math.random(), x] as const).sort((p, q) => p[0] - q[0]).map(([, x]) => x);
  async function tipos(): Promise<Array<{ tipo: string; email: string }>> {
    const conc = await criarConta(a, A);
    const pend = novoEmail();
    await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: { email: pend, nome: 'Pessoa Ficticia', uf: 'SP', aceites: { termos: '2026-12-06', privacidade: '2026-12-05' }, maioridade: true } });
    return [{ tipo: 'desconhecida', email: novoEmail() }, { tipo: 'pendente', email: pend }, { tipo: 'concluida', email: conc.email }];
  }
  const rec = (bff: Bff, email: string): Promise<Resp> => http(bff.url, 'POST', '/api/auth/recuperar', { ip: novoIp(), corpo: { email } });
  const sem = (r: Resp) => ({ status: r.status, corpo: { ...r.json, requisicao_id: undefined } });

  it('(a) canal fechado e o envio falha DEPOIS da classificação: 202 para os três, um por vez; a falha só abre o canal para os seguintes', async () => {
    flags.canalReal = true;
    try {
      const mudo = await a.criarBff({ auth: { ...criarAuthSimulado(a.auth.url), recuperar: async () => false, convidar: async () => null } });
      for (const t of await tipos()) {
        await a.adm.query('DELETE FROM balcao.canal');
        const r = await rec(mudo, t.email);
        expect([t.tipo, r.status]).toEqual([t.tipo, 202]);
      }
    } finally {
      flags.canalReal = false;
      await a.adm.query('DELETE FROM balcao.canal');
    }
  });

  it('(b) canal já aberto antes: o MESMO 503 para os três, em sequência e em paralelo, antes de classificar (nada enviado nem reservado)', async () => {
    flags.canalReal = true;
    try {
      const ts = await tipos();
      await a.adm.query(`INSERT INTO balcao.canal (nome, ligado, estado, falhas, aberto_ate, erro_codigo) VALUES ('email', true, 'degradado', 1, now() + interval '10 minutes', 'FALHA_ENVIO') ON CONFLICT (nome) DO UPDATE SET estado = 'degradado', aberto_ate = now() + interval '10 minutes'`);
      const antes = (await a.caixa()).length;
      const ev = Number((await a.q<{ n: string }>('SELECT count(*) AS n FROM balcao.email_evento'))[0]?.n);
      const seq: Resp[] = [];
      for (const t of ts) seq.push(await rec(A, t.email));
      const par = await Promise.all(ts.map((t) => rec(B, t.email)));
      for (const r of [...seq, ...par]) expect(sem(r)).toEqual({ status: 503, corpo: { erro: { codigo: 'EMAIL_INDISPONIVEL', mensagem: 'Não foi possível enviar o e-mail agora. Tente mais tarde.' }, requisicao_id: undefined } });
      expect((await a.caixa()).length).toBe(antes);
      expect(Number((await a.q<{ n: string }>('SELECT count(*) AS n FROM balcao.email_evento'))[0]?.n)).toBe(ev);
    } finally {
      flags.canalReal = false;
      await a.adm.query('DELETE FROM balcao.canal');
    }
  });

  it('(c) corrida: 20 rodadas com a ordem embaralhada; cada resposta é 202 ou o 503 neutro, e o 503 é idêntico para qualquer tipo', async () => {
    flags.canalReal = true;
    const contagem: Record<string, { n202: number; n503: number }> = {};
    try {
      const mudo = await a.criarBff({ auth: { ...criarAuthSimulado(a.auth.url), recuperar: async () => false, convidar: async () => null } });
      const ts = await tipos();
      for (let i = 0; i < 20; i++) {
        await a.adm.query('DELETE FROM balcao.canal');
        await a.adm.query(`DELETE FROM balcao.email_evento`);
        const ordem = embaralhar(ts);
        const rs = await Promise.all(ordem.map((t) => rec(mudo, t.email)));
        const neutro503 = sem(rs.find((r) => r.status === 503) ?? rs[0] as Resp);
        rs.forEach((r, k) => {
          const t = (ordem[k] as { tipo: string }).tipo;
          contagem[t] ??= { n202: 0, n503: 0 };
          expect([202, 503], `${t} rodada ${i}`).toContain(r.status);
          if (r.status === 202) { contagem[t].n202++; expect(r.json).toEqual({ aceito: true }); } else { contagem[t].n503++; expect(sem(r)).toEqual(neutro503); }
        });
        // o 503 só existe se outro pedido da MESMA rodada já tinha aberto o canal; nunca por causa do tipo
        if (rs.some((r) => r.status === 503)) expect((await a.q<{ estado: string }>(`SELECT estado FROM balcao.canal WHERE nome = 'email'`))[0]?.estado).toBe('degradado');
      }
      // nenhum tipo é tratado de forma fixa: se algum tipo recebeu SEMPRE 503 ou SEMPRE 202 em todas as rodadas, o resultado seguiria o tipo
      const sempre503 = Object.entries(contagem).filter(([, v]) => v.n202 === 0).map(([k]) => k);
      expect(sempre503, JSON.stringify(contagem)).toEqual([]);
    } finally {
      flags.canalReal = false;
      await a.adm.query('DELETE FROM balcao.canal');
    }
  });
});

describe('negativo geral dos testes HTTP', () => {
  it('uma senha errada na reautenticação não libera o telefone (o teste de reautenticação exige a senha certa)', async () => {
    const s = await pessoa();
    const r = await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: ERRADA } });
    expect(r.status).toBe(401);
    expect((await envia(s, 'PUT', '/api/conta/contato', { tipo: 'telefone', telefone: TEL, consentimento_versao: '2026-12-05' })).status).toBe(403);
  });
});
