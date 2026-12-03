/**
 * Auth REAL do Supabase (GoTrue), L2B2. Só com a chave secreta, no BFF. Regras tiradas da prova R3 (infra/provas/r3-resultado.md):
 * - Login e links levam `Sb-Forwarded-For` com o IP da pessoa (CF-Connecting-IP); sem ele o site inteiro divide um só limite.
 * - Toda sessão que o Auth abre (login, conferência de link) é encerrada aqui mesmo: o token nunca sai do adaptador.
 * - `sair`: 204, ou 403 `session_not_found`, é sessão confirmadamente encerrada; o resto é "não confirmado".
 * - Pendente já confirmado: o convite dá 422 `email_exists`; aí vai o link `magiclink` de conclusão (o banco decide o escopo).
 * Sem módulos do Node.
 */
import type { AuthPort, ResultadoEntrada, ResultadoLink } from './portas.ts';

export interface OpcoesAuthSupabase {
  /** https://<ref>.supabase.co (sem barra final). */
  url: string;
  chaveSecreta: string;
  /** Endereço base dos links dos e-mails (redirect_to), ex.: https://balcao.pages.dev. */
  site?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

interface Resp {
  status: number;
  json: Record<string, unknown> | null;
}

/** Tipo do link no contrato → tipos aceitos pelo Auth, em ordem (o e-mail de conclusão de pendente confirmado é magiclink). */
const TIPOS_AUTH: Record<string, readonly string[]> = {
  convite: ['invite', 'magiclink'],
  recuperacao: ['recovery'],
  troca_email: ['email_change']
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function criarAuthSupabase(op: OpcoesAuthSupabase): AuthPort {
  const f = op.fetch ?? fetch;
  const t = op.timeoutMs ?? 5000;
  const base = `${op.url.replace(/\/+$/, '')}/auth/v1`;
  const redirecionar = op.site ? `?redirect_to=${encodeURIComponent(op.site.replace(/\/+$/, '') + '/confirmar')}` : '';

  const chamar = async (metodo: string, caminho: string, o: { corpo?: unknown; bearer?: string; ip?: string | null } = {}): Promise<Resp | null> => {
    const h: Record<string, string> = { apikey: op.chaveSecreta, authorization: `Bearer ${o.bearer ?? op.chaveSecreta}`, 'content-type': 'application/json' };
    if (o.ip) h['sb-forwarded-for'] = o.ip;
    try {
      const r = await f(`${base}${caminho}`, {
        method: metodo, headers: h, signal: AbortSignal.timeout(t),
        ...(o.corpo === undefined ? {} : { body: JSON.stringify(o.corpo) })
      });
      const texto = await r.text();
      let json: Record<string, unknown> | null = null;
      try {
        const j: unknown = texto ? JSON.parse(texto) : null;
        json = j !== null && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
      } catch { json = null; }
      return { status: r.status, json };
    } catch {
      return null; // rede, timeout ou conexão cortada
    }
  };
  const idDe = (j: Record<string, unknown> | null): string | null => {
    const u = j?.user;
    const id = u !== null && typeof u === 'object' ? (u as Record<string, unknown>).id : j?.id;
    return typeof id === 'string' && UUID.test(id) ? id.toLowerCase() : null;
  };
  const codigo = (j: Record<string, unknown> | null): string => (typeof j?.error_code === 'string' ? j.error_code : typeof j?.code === 'string' ? j.code : '');

  async function sair(acesso: string): Promise<boolean> {
    const r = await chamar('POST', '/logout?scope=local', { bearer: acesso });
    if (!r) return false;
    return r.status === 204 || r.status === 200 || (r.status === 403 && codigo(r.json) === 'session_not_found');
  }

  async function entrar(email: string, senha: string, ip?: string | null): Promise<ResultadoEntrada> {
    const r = await chamar('POST', '/token?grant_type=password', { corpo: { email, password: senha }, ip });
    if (!r) return { tipo: 'indefinido' };
    if (r.status === 200) {
      const acesso = r.json?.access_token;
      const id = idDe(r.json);
      return typeof acesso === 'string' && id ? { tipo: 'ok', userId: id, acesso } : { tipo: 'indefinido', http: 200 };
    }
    if (r.status === 429 || r.status >= 500 || r.status < 400) return { tipo: 'indefinido', http: r.status };
    return { tipo: 'recusada', http: r.status };
  }

  return {
    entrar,
    sair,

    async convidar(email) {
      const r = await chamar('POST', `/invite${redirecionar}`, { corpo: { email } });
      if (!r) return null;
      if (r.status === 200) {
        const id = idDe(r.json);
        return id ? { userId: id } : null;
      }
      if (r.status !== 422 || codigo(r.json) !== 'email_exists') return null;
      // Pendente que já confirmou o e-mail: o id sai do link administrativo (não envia nada) e o envio é o magiclink.
      const g = await chamar('POST', '/admin/generate_link', { corpo: { type: 'magiclink', email } });
      const id = g?.status === 200 ? idDe(g.json) : null;
      if (!id) return null;
      const o = await chamar('POST', `/otp${redirecionar}`, { corpo: { email, create_user: false } });
      return o?.status === 200 ? { userId: id } : null;
    },

    async recuperar(email, ip) {
      const r = await chamar('POST', `/recover${redirecionar}`, { corpo: { email }, ip });
      return r?.status === 200;
    },

    async verificarLink(tokenHash, tipo, ip): Promise<ResultadoLink> {
      const tipos = TIPOS_AUTH[tipo];
      if (!tipos) return { tipo: 'invalido' };
      for (const tipoAuth of tipos) {
        const r = await chamar('POST', '/verify', { corpo: { type: tipoAuth, token_hash: tokenHash }, ip });
        if (!r || r.status === 429 || r.status >= 500) return { tipo: 'indisponivel' };
        if (r.status !== 200) continue; // 403 otp_expired e afins: tenta o próximo tipo aceito
        const id = idDe(r.json);
        if (!id) return { tipo: 'indisponivel' };
        // O Auth abriu uma sessão só por verificar o link: encerra já. Sem confirmar, não segue (503, nada é aberto aqui).
        const acesso = r.json?.access_token;
        if (typeof acesso === 'string' && !(await sair(acesso))) return { tipo: 'indisponivel' };
        return { tipo: 'ok', userId: id };
      }
      return { tipo: 'invalido' };
    },

    async usuario(userId) {
      if (!UUID.test(userId)) return null;
      const r = await chamar('GET', `/admin/users/${userId}`);
      const e = r?.json?.email;
      return r?.status === 200 && typeof e === 'string' ? { email: e } : null;
    },

    async definirSenha(userId, senha) {
      if (!UUID.test(userId)) return false;
      const r = await chamar('PUT', `/admin/users/${userId}`, { corpo: { password: senha } });
      return r?.status === 200;
    },

    async trocarEmail(userId, novoEmail, cred) {
      // O Auth só envia a confirmação ao endereço novo a partir da sessão da própria pessoa (PUT /user).
      // A sessão vive só aqui dentro: entra, pede a troca e sai.
      if (!cred) return false;
      const a = await entrar(cred.email, cred.senha, cred.ip);
      if (a.tipo !== 'ok') return false;
      if (a.userId !== userId.toLowerCase()) {
        await sair(a.acesso);
        return false;
      }
      const r = await chamar('PUT', `/user${redirecionar}`, { corpo: { email: novoEmail }, bearer: a.acesso, ip: cred.ip });
      await sair(a.acesso); // sessão do Auth que fique aberta não sai daqui: o token é descartado de qualquer forma
      return r?.status === 200;
    },

    async apagarUsuario(userId) {
      if (!UUID.test(userId)) return false;
      const r = await chamar('DELETE', `/admin/users/${userId}`);
      return r?.status === 200 || r?.status === 404; // 404: já não existe (repetir a etapa é seguro)
    }
  };
}
