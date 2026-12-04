import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { montarErro } from '@balcao/shared/contratos';
import { chamar, definirCsrf, limparEstado, sessao } from './cliente';

const SENHA_TESTE = 'valor-de-teste-123';
const ID = 'a0000000-0000-4000-8000-000000000001';
const CSRF = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWo';
const SESSAO = {
  visitante: false,
  conta: { id: ID, nome: 'Maria Silva', uf: 'SP', email: 'maria@exemplo.com.br', email_confirmado: true, estado: 'ativa' },
  suspensao: null,
  papeis: ['usuario'],
  escopo: 'completo',
  csrf: CSRF,
  reautenticado_ate: null,
};

const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
const erro = (codigo: Parameters<typeof montarErro>[0], status: number, extra: { tentar_em?: string } = {}) =>
  json(montarErro(codigo, 'Mensagem do servidor.', 'a0000000-0000-4000-8000-0000000000aa', extra), status);

let fetchSim: ReturnType<typeof vi.fn>;
beforeEach(() => {
  limparEstado();
  fetchSim = vi.fn();
  vi.stubGlobal('fetch', fetchSim);
});
afterEach(() => vi.unstubAllGlobals());

const cab = (i = 0) => (fetchSim.mock.calls[i]?.[1] as RequestInit).headers as Record<string, string>;

describe('apiClient', () => {
  it('traduz o envelope de erro sem inventar texto', async () => {
    fetchSim.mockResolvedValueOnce(erro('CREDENCIAL_INVALIDA', 401)).mockResolvedValueOnce(json({ visitante: true }));
    const r = await chamar('POST /auth/login', { corpo: { email: 'a@b.com', senha: 'x' } });
    expect(r.ok).toBe(false);
    if (!r.ok && r.erro.tipo === 'api') {
      expect(r.erro.codigo).toBe('CREDENCIAL_INVALIDA');
      expect(r.erro.status).toBe(401);
      expect(r.erro.mensagem).toBe('Mensagem do servidor.');
      expect(r.erro.requisicaoId).toMatch(/^a0000000/);
    } else throw new Error('esperava erro de API');
  });

  it('guarda o X-CSRF só em memória e o envia nos métodos que alteram dados', async () => {
    fetchSim.mockResolvedValueOnce(json(SESSAO));
    await sessao();
    fetchSim.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const r = await chamar('POST /auth/logout');
    expect(r.ok).toBe(true);
    expect(cab(1)['X-CSRF']).toBe(CSRF);
    expect(cab(0)['X-CSRF']).toBeUndefined();
  });

  it('sem sessão não manda X-CSRF e apagar o CSRF o remove', async () => {
    definirCsrf(CSRF);
    definirCsrf(null);
    fetchSim.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await chamar('POST /auth/logout');
    expect(cab()['X-CSRF']).toBeUndefined();
  });

  it('não monta Cookie à mão e usa só a mesma origem', async () => {
    fetchSim.mockResolvedValueOnce(json({ visitante: true }));
    await sessao();
    const [url, init] = fetchSim.mock.calls[0] as [string, RequestInit];
    expect(url.startsWith('/api/')).toBe(true);
    expect(init.credentials).toBe('same-origin');
    const nomes = Object.keys(cab()).map((n) => n.toLowerCase());
    expect(nomes).not.toContain('cookie');
    expect(nomes).not.toContain('authorization');
  });

  it('429 traz tentar_em para a tela mostrar "volta em"', async () => {
    const quando = '2026-12-01T15:00:00Z';
    fetchSim.mockResolvedValueOnce(erro('LIMITE_ATINGIDO', 429, { tentar_em: quando }));
    const r = await chamar('POST /auth/recuperar', { corpo: { email: 'a@b.com' } });
    expect(!r.ok && r.erro.tipo === 'api' && r.erro.status === 429 && r.erro.tentarEm === quando).toBe(true);
  });

  it('429 com Retry-After em segundos vira retryAfterS; valor estranho é ignorado', async () => {
    const com = (v: string) => { const resp = erro('LIMITE_ATINGIDO', 429, { tentar_em: '2026-12-01T15:00:00Z' }); resp.headers.set('retry-after', v); return resp; };
    fetchSim.mockResolvedValueOnce(com('45'));
    const r = await chamar('POST /auth/recuperar', { corpo: { email: 'a@b.com' } });
    expect(!r.ok && r.erro.tipo === 'api' ? r.erro.retryAfterS : 'x').toBe(45);
    fetchSim.mockResolvedValueOnce(com('Wed, 21 Oct 2026 07:28:00 GMT'));
    const r2 = await chamar('POST /auth/recuperar', { corpo: { email: 'a@b.com' } });
    expect(!r2.ok && r2.erro.tipo === 'api' ? r2.erro.retryAfterS : 'x').toBeUndefined();
  });

  it('503 mantém o código para a tela decidir', async () => {
    fetchSim.mockResolvedValueOnce(erro('EMAIL_INDISPONIVEL', 503));
    const r = await chamar('POST /auth/cadastro', {
      corpo: { email: 'a@b.com', nome: 'Maria Silva', uf: 'SP', aceites: { termos: '2026-12-01', privacidade: '2026-12-01' }, maioridade: true },
    });
    expect(!r.ok && r.erro.tipo === 'api' && r.erro.status === 503 && r.erro.codigo === 'EMAIL_INDISPONIVEL').toBe(true);
  });

  it('REAUTENTICACAO_INCOMPLETA chega como 503 com o código e sem repetir o POST', async () => {
    fetchSim.mockResolvedValueOnce(erro('REAUTENTICACAO_INCOMPLETA', 503));
    const r = await chamar('POST /auth/reautenticar', { corpo: { senha: SENHA_TESTE } });
    expect(!r.ok && r.erro.tipo === 'api' && r.erro.codigo === 'REAUTENTICACAO_INCOMPLETA').toBe(true);
    expect(fetchSim).toHaveBeenCalledTimes(1);
  });

  it('dado inválido nem sai do navegador', async () => {
    const r = await chamar('POST /auth/login', { corpo: { email: 'isto-nao-e-email', senha: 'x' } });
    expect(!r.ok && r.erro.tipo === 'validacao').toBe(true);
    expect(fetchSim).not.toHaveBeenCalled();
  });

  it('falha de rede vira erro de rede', async () => {
    fetchSim.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const r = await chamar('POST /auth/recuperar', { corpo: { email: 'a@b.com' } });
    expect(!r.ok && r.erro.tipo === 'rede').toBe(true);
  });

  it('401 em POST atualiza a sessão uma vez e não repete o POST', async () => {
    fetchSim.mockResolvedValueOnce(erro('NAO_AUTENTICADO', 401)).mockResolvedValueOnce(json({ visitante: true }));
    const r = await chamar('POST /auth/logout');
    expect(r.ok).toBe(false);
    expect(fetchSim).toHaveBeenCalledTimes(2);
    expect(String(fetchSim.mock.calls[1]?.[0])).toBe('/api/sessao');
  });
});
