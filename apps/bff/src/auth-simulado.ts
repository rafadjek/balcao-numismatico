/** Adaptador do Auth SIMULADO (tests/simuladores/auth). O adaptador real (Supabase) é da L2B2, depois da prova R3. */
import type { AuthPort, ResultadoEntrada, ResultadoLink } from './portas.ts';

interface Resp {
  status: number;
  json: Record<string, unknown> | null;
}

export function criarAuthSimulado(base: string, op: { timeoutMs?: number } = {}): AuthPort {
  const timeoutMs = op.timeoutMs ?? 3000;
  const chamar = async (metodo: string, caminho: string, corpo?: unknown, cab: Record<string, string> = {}): Promise<Resp | null> => {
    try {
      const r = await fetch(`${base}${caminho}`, {
        method: metodo,
        headers: { 'content-type': 'application/json', ...cab },
        ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      let json: Record<string, unknown> | null = null;
      try {
        const j: unknown = await r.json();
        json = j !== null && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
      } catch {
        json = null;
      }
      return { status: r.status, json };
    } catch {
      return null; // rede, timeout ou conexão cortada
    }
  };
  const idDe = (j: Record<string, unknown> | null): string | null => {
    const u = j?.user;
    const id = u !== null && typeof u === 'object' ? (u as Record<string, unknown>).id : undefined;
    return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id.toLowerCase() : null;
  };
  return {
    async entrar(email, senha): Promise<ResultadoEntrada> {
      const r = await chamar('POST', '/token', { email, password: senha });
      if (!r) return { tipo: 'indefinido' };
      if (r.status === 200) {
        const acesso = r.json?.access_token;
        const id = idDe(r.json);
        return typeof acesso === 'string' && id ? { tipo: 'ok', userId: id, acesso } : { tipo: 'indefinido', http: 200 };
      }
      if (r.status === 429 || r.status >= 500 || r.status < 400) return { tipo: 'indefinido', http: r.status };
      return { tipo: 'recusada', http: r.status };
    },
    async sair(acesso) {
      const r = await chamar('POST', '/logout', {}, { authorization: `Bearer ${acesso}` });
      return r !== null && (r.status === 204 || r.status === 200);
    },
    async convidar(email) {
      const r = await chamar('POST', '/invite', { email });
      const id = r?.json?.id;
      return r?.status === 200 && typeof id === 'string' ? { userId: id.toLowerCase() } : null;
    },
    async recuperar(email) {
      const r = await chamar('POST', '/recover', { email });
      return r?.status === 200;
    },
    async verificarLink(tokenHash, tipo): Promise<ResultadoLink> {
      const r = await chamar('POST', '/verify', { token_hash: tokenHash, type: tipo });
      if (!r || r.status === 429 || r.status >= 500) return { tipo: 'indisponivel' };
      const id = idDe(r.json);
      return r.status === 200 && id ? { tipo: 'ok', userId: id } : { tipo: 'invalido' };
    },
    async usuario(userId) {
      const r = await chamar('GET', `/admin/users/${userId}`);
      const e = r?.json?.email;
      return r?.status === 200 && typeof e === 'string' ? { email: e } : null;
    },
    async definirSenha(userId, senha) {
      const r = await chamar('PUT', `/admin/users/${userId}`, { password: senha });
      return r?.status === 200;
    },
    async trocarEmail(userId, novoEmail) { // o simulador não precisa do token: a senha já foi conferida em `entrar`
      const r = await chamar('POST', '/email-change', { user_id: userId, new_email: novoEmail });
      return r?.status === 200;
    },
    async apagarUsuario(userId) {
      const r = await chamar('DELETE', `/admin/users/${userId}`);
      return r?.status === 200 || r?.status === 404; // 404: já não existe (repetir a etapa é seguro)
    }
  };
}
