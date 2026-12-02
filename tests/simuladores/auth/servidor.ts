/**
 * Simulador do Auth + e-mail (L1g, pronto para L2B1): login, logout, convite, links e exclusão de usuário,
 * com pessoas fictícias (domínio .invalid). Falhas por cabeçalho `X-Simular-Falha: <status>`.
 * Os e-mails "enviados" ficam numa caixa em memória, lida em GET /__caixa (nunca saem do processo).
 */
import { randomUUID } from 'node:crypto';
import { executarComoPrograma, lerJson, responder, subir, type Pedido, type Simulador } from './base.ts';

export const USUARIOS_FICTICIOS = {
  'ana@exemplo.invalid': { id: '00000000-0000-4000-8000-000000000001', senha: 'senha-ficticia-001' },
  'beto@exemplo.invalid': { id: '00000000-0000-4000-8000-000000000002', senha: 'senha-ficticia-002' }
} as const;

export async function iniciarSimulador(porta = 0): Promise<Simulador & { estado: () => Estado }> {
  const usuarios = new Map<string, { id: string; senha: string }>(Object.entries(USUARIOS_FICTICIOS).map(([k, v]) => [k, { ...v }]));
  const sessoes = new Set<string>();
  const convites = new Map<string, string>();
  const caixa: { para: string; link: string }[] = [];
  const contagem = { token: 0, logout: 0, invite: 0, apagar: 0 };

  const tratar = (p: Pedido) => {
    const falha = Number(p.req.headers['x-simular-falha']);
    if (Number.isInteger(falha) && falha >= 400 && falha <= 599) return responder(p.res, falha, { erro: 'falha simulada' });
    const j = p.metodo === 'POST' ? lerJson(p) : null;
    if (p.metodo === 'POST' && p.caminho === '/token') {
      contagem.token++;
      const email = typeof j?.email === 'string' ? j.email.trim().toLowerCase() : '';
      const u = usuarios.get(email);
      if (!u || j?.password !== u.senha) return responder(p.res, 400, { erro: 'invalid_grant' });
      const acesso = `acesso-ficticio-${randomUUID()}`;
      sessoes.add(acesso);
      return responder(p.res, 200, { access_token: acesso, user: { id: u.id } });
    }
    if (p.metodo === 'POST' && p.caminho === '/logout') {
      contagem.logout++;
      const t = /^Bearer (.+)$/.exec(String(p.req.headers.authorization ?? ''))?.[1];
      if (!t || !sessoes.delete(t)) return responder(p.res, 401, { erro: 'token inválido' });
      return responder(p.res, 204);
    }
    if (p.metodo === 'POST' && p.caminho === '/invite') {
      contagem.invite++;
      const email = typeof j?.email === 'string' ? j.email.trim().toLowerCase() : '';
      if (!/^[^@\s]+@[^@\s]+\.invalid$/.test(email)) return responder(p.res, 422, { erro: 'e-mail inválido' });
      const existente = usuarios.get(email);
      const id = existente?.id ?? randomUUID();
      if (!existente) usuarios.set(email, { id, senha: '' });
      const hash = `th-${randomUUID().replace(/-/g, '')}`;
      convites.set(hash, id);
      caixa.push({ para: email, link: `http://127.0.0.1/confirmar#th=${hash}&tipo=convite` });
      return responder(p.res, 200, { id });
    }
    if (p.metodo === 'POST' && p.caminho === '/verify') {
      const id = convites.get(String(j?.token_hash ?? ''));
      return id ? responder(p.res, 200, { user: { id } }) : responder(p.res, 400, { erro: 'link inválido' });
    }
    const apagar = /^\/admin\/users\/([0-9a-f-]{36})$/.exec(p.caminho);
    if (p.metodo === 'DELETE' && apagar) {
      contagem.apagar++;
      for (const [k, v] of usuarios) {
        if (v.id !== apagar[1]) continue;
        usuarios.delete(k);
        return responder(p.res, 200, {});
      }
      return responder(p.res, 404, { erro: 'não encontrado' });
    }
    if (p.metodo === 'GET' && p.caminho === '/__caixa') return responder(p.res, 200, { caixa });
    if (p.metodo === 'GET' && p.caminho === '/__estado') return responder(p.res, 200, { ...contagem, sessoes: sessoes.size, usuarios: usuarios.size });
    return responder(p.res, 404, { erro: 'não encontrado' });
  };
  const sim = await subir(tratar, porta);
  return { ...sim, estado: () => ({ ...contagem, sessoes: sessoes.size, usuarios: usuarios.size }) };
}

export interface Estado {
  token: number;
  logout: number;
  invite: number;
  apagar: number;
  sessoes: number;
  usuarios: number;
}

await executarComoPrograma('auth', import.meta.url, iniciarSimulador);
