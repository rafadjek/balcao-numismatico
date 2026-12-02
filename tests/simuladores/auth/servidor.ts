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
  const trocas = new Map<string, { id: string; novo: string }>(); // troca de e-mail: link enviado ao endereço NOVO
  const caixa: { para: string; link: string }[] = [];
  const contagem = { token: 0, logout: 0, invite: 0, apagar: 0 };
  // Comportamentos programáveis pelos testes (L2B1b). Só mudam o que o teste pede.
  const modos: { token: string; logout: string; idOverride: string | null } = { token: 'ok', logout: 'ok', idOverride: null };
  let barreira: { n: number; email: string | null; esperando: Array<() => void> } | null = null;
  const porEmail = new Map<string, number>();
  const emitidos: string[] = [];
  const caixaRecuperacao: string[] = [];
  let maxSimultaneas = 0;
  let simultaneas = 0;

  const tratar = async (p: Pedido) => {
    const falha = Number(p.req.headers['x-simular-falha']);
    if (Number.isInteger(falha) && falha >= 400 && falha <= 599) return responder(p.res, falha, { erro: 'falha simulada' });
    const j = p.metodo === 'POST' || p.metodo === 'PUT' ? lerJson(p) : null;
    if (p.metodo === 'POST' && p.caminho === '/token') {
      contagem.token++;
      const email = typeof j?.email === 'string' ? j.email.trim().toLowerCase() : '';
      porEmail.set(email, (porEmail.get(email) ?? 0) + 1);
      simultaneas++;
      maxSimultaneas = Math.max(maxSimultaneas, simultaneas);
      try {
        const b = barreira;
        if (b && (b.email === null || b.email === email)) {
          await new Promise<void>((liberar) => {
            b.esperando.push(liberar);
            if (b.esperando.length >= b.n) {
              if (barreira === b) barreira = null;
              b.esperando.forEach((f) => f());
            } else setTimeout(() => { if (barreira === b) barreira = null; liberar(); }, 4000).unref();
          });
        }
        if (modos.token === 'timeout') return; // nunca responde
        if (modos.token === '429') return responder(p.res, 429, { erro: 'limite' });
        if (modos.token === '500') return responder(p.res, 500, { erro: 'falha' });
        if (modos.token === 'lixo') return responder(p.res, 200, { x: 1 });
        const u = usuarios.get(email);
        if (!u || u.senha === '' || j?.password !== u.senha) return responder(p.res, 400, { erro: 'invalid_grant' });
        const acesso = `acesso-ficticio-${randomUUID()}`;
        sessoes.add(acesso);
        emitidos.push(acesso);
        return responder(p.res, 200, { access_token: acesso, user: { id: modos.idOverride ?? u.id } });
      } finally {
        simultaneas--;
      }
    }
    if (p.metodo === 'POST' && p.caminho === '/logout') {
      contagem.logout++;
      if (modos.logout === 'timeout') return;
      if (modos.logout === '500') return responder(p.res, 500, { erro: 'falha' });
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
    if (p.metodo === 'POST' && p.caminho === '/email-change') {
      const id = String(j?.user_id ?? '');
      const novo = String(j?.new_email ?? '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.invalid$/.test(novo) || ![...usuarios.values()].some((u) => u.id === id)) return responder(p.res, 422, { erro: 'pedido inválido' });
      if (!usuarios.has(novo)) {
        const hash = `th-troca-${randomUUID().replace(/-/g, '')}`;
        trocas.set(hash, { id, novo });
        caixa.push({ para: novo, link: `http://127.0.0.1/confirmar#th=${hash}&tipo=troca_email` });
      }
      return responder(p.res, 200, {}); // neutro: igual com endereço livre ou já usado
    }
    if (p.metodo === 'POST' && p.caminho === '/verify') {
      const th = String(j?.token_hash ?? '');
      const troca = trocas.get(th);
      if (troca) {
        // o tipo precisa bater (link de troca nunca vale como convite ou recuperação) e o link vale uma vez
        if (j?.type !== 'troca_email') return responder(p.res, 400, { erro: 'link inválido' });
        trocas.delete(th);
        for (const [k, v] of usuarios) if (v.id === troca.id) { usuarios.delete(k); usuarios.set(troca.novo, v); break; }
        return responder(p.res, 200, { user: { id: troca.id } });
      }
      if (j?.type === 'troca_email') return responder(p.res, 400, { erro: 'link inválido' });
      const id = convites.get(th);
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
    if (p.metodo === 'POST' && p.caminho === '/recover') {
      const email = typeof j?.email === 'string' ? j.email.trim().toLowerCase() : '';
      const u = usuarios.get(email);
      if (u) {
        const hash = `th-rec-${randomUUID().replace(/-/g, '')}`;
        convites.set(hash, u.id);
        caixaRecuperacao.push(email);
        caixa.push({ para: email, link: `http://127.0.0.1/confirmar#th=${hash}&tipo=recuperacao` });
      }
      return responder(p.res, 200, {});
    }
    const admin = /^\/admin\/users\/([0-9a-f-]{36})$/.exec(p.caminho);
    if (admin && p.metodo === 'GET') {
      for (const [k, v] of usuarios) if (v.id === admin[1]) return responder(p.res, 200, { id: v.id, email: k });
      return responder(p.res, 404, { erro: 'não encontrado' });
    }
    if (admin && p.metodo === 'PUT') {
      for (const v of usuarios.values()) if (v.id === admin[1]) { v.senha = String(j?.password ?? ''); return responder(p.res, 200, {}); }
      return responder(p.res, 404, { erro: 'não encontrado' });
    }
    // ---- controle dos testes
    if (p.metodo === 'POST' && p.caminho === '/__usuario') {
      const email = String(j?.email ?? '').toLowerCase();
      const id = typeof j?.id === 'string' ? j.id : randomUUID();
      usuarios.set(email, { id, senha: String(j?.senha ?? '') });
      return responder(p.res, 200, { id });
    }
    if (p.metodo === 'POST' && p.caminho === '/__modo') {
      if (typeof j?.token === 'string') modos.token = j.token;
      if (typeof j?.logout === 'string') modos.logout = j.logout;
      if ('idOverride' in (j ?? {})) modos.idOverride = typeof j?.idOverride === 'string' ? j.idOverride : null;
      if (j?.barreira && typeof j.barreira === 'object') {
        const b = j.barreira as { n?: number; email?: string };
        barreira = { n: Number(b.n ?? 2), email: typeof b.email === 'string' ? b.email.toLowerCase() : null, esperando: [] };
      }
      if (j?.zerar === true) { porEmail.clear(); emitidos.length = 0; caixaRecuperacao.length = 0; maxSimultaneas = 0; Object.assign(contagem, { token: 0, logout: 0, invite: 0, apagar: 0 }); }
      return responder(p.res, 200, {});
    }
    if (p.metodo === 'GET' && p.caminho === '/__emitidos') return responder(p.res, 200, { emitidos });
    if (p.metodo === 'GET' && p.caminho === '/__detalhe') return responder(p.res, 200, { ...contagem, porEmail: Object.fromEntries(porEmail), maxSimultaneas, recuperacoes: caixaRecuperacao });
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
