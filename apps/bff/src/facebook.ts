/**
 * Página do Facebook (M4, F11): publicação e retirada pela Graph API com o token da PÁGINA.
 * O token só existe aqui (variável FACEBOOK_TOKEN do Pages): nunca vai para o banco, log, erro ou tela.
 * O post é um link para o anúncio no site: o Facebook monta a prévia com a foto principal recodificada (og:image) e o título.
 * O texto leva só título, preço, UF, código e link (A88): nunca telefone, e-mail ou localização exata.
 */
export type Falha = { tipo: 'falha'; codigo: string; degradar: boolean };
export interface FacebookPort {
  /** De quem é o token (A90): o id precisa ser o da página configurada. */
  quemSou(): Promise<{ tipo: 'ok'; id: string; nome: string } | Falha>;
  publicar(texto: string, link: string): Promise<{ tipo: 'ok'; postId: string } | { tipo: 'incerto' } | Falha>;
  retirar(postId: string): Promise<{ tipo: 'ok' } | { tipo: 'nao_existe' } | Falha>;
  /** Procura entre os posts recentes da página um que tenha o código do anúncio (resultado incerto, plano 12). */
  procurar(codigo: string): Promise<{ tipo: 'achado'; postId: string } | { tipo: 'nao_achado' } | Falha>;
}
export interface ConfigFacebook { paginaId: string; token: string }

export const GRAPH = 'https://graph.facebook.com/v23.0';
const POST_ID = /^[0-9_]{1,80}$/;

/**
 * Erro da Graph em código nosso. degradar = o problema é do canal inteiro (token, permissão, limite), não do post:
 * o canal pausa 15 min sem afetar o site (A91).
 * 190 token inválido/vencido; 10, 200-299 permissão; 4, 17, 32, 613, 80001 limite; 100/33 objeto inexistente.
 */
export function classificar(status: number, corpo: unknown): Falha & { inexistente: boolean } {
  const e = (corpo as { error?: { code?: unknown; error_subcode?: unknown } } | null)?.error ?? {};
  const code = typeof e.code === 'number' ? e.code : -1;
  const sub = typeof e.error_subcode === 'number' ? e.error_subcode : -1;
  if (code === 190 || code === 102) return { tipo: 'falha', codigo: 'TOKEN_EXPIRADO', degradar: true, inexistente: false };
  if (code === 10 || (code >= 200 && code <= 299)) return { tipo: 'falha', codigo: 'SEM_PERMISSAO', degradar: true, inexistente: false };
  if ([4, 17, 32, 613, 80001].includes(code)) return { tipo: 'falha', codigo: 'LIMITE_META', degradar: true, inexistente: false };
  if ((code === 100 && sub === 33) || status === 404) return { tipo: 'falha', codigo: 'NAO_EXISTE', degradar: false, inexistente: true };
  if (status >= 500) return { tipo: 'falha', codigo: 'META_INDISPONIVEL', degradar: false, inexistente: false };
  return { tipo: 'falha', codigo: 'META_RECUSOU', degradar: false, inexistente: false };
}

/** Texto do post (A88). Sem contato de ninguém: o interessado fala com o vendedor pelo site. */
export function textoPost(a: { titulo: string; preco_formatado: string; uf: string; codigo: string; replica: boolean }, link: string): string {
  return [
    a.titulo,
    `${a.preco_formatado} · ${a.uf}${a.replica ? ' · réplica (declarada pelo vendedor)' : ''}`,
    `Código ${a.codigo}`,
    '',
    `Veja as fotos e fale com o vendedor no Balcão Numismático: ${link}`
  ].join('\n').slice(0, 2000);
}

export function criarFacebookGraph(cfg: ConfigFacebook, op: { base?: string; fetch?: typeof fetch; timeoutMs?: number } = {}): FacebookPort {
  const base = op.base ?? GRAPH;
  const f = op.fetch ?? fetch;
  const t = op.timeoutMs ?? 15_000;
  const ler = async (r: Response): Promise<unknown> => { try { return await r.json(); } catch { return null; } };
  // O token vai no corpo (POST) ou no cabeçalho Authorization (GET/DELETE): nunca na URL, para não cair em log de ninguém.
  const auth = { authorization: `Bearer ${cfg.token}` };
  return {
    async quemSou() {
      try {
        const r = await f(`${base}/me?fields=id,name`, { headers: auth, signal: AbortSignal.timeout(t) });
        const j = (await ler(r)) as { id?: unknown; name?: unknown } | null;
        if (r.status !== 200 || typeof j?.id !== 'string') { const c = classificar(r.status, j); return { tipo: 'falha', codigo: c.codigo, degradar: c.degradar }; }
        return { tipo: 'ok', id: j.id, nome: typeof j.name === 'string' ? j.name.slice(0, 120) : '' };
      } catch {
        return { tipo: 'falha', codigo: 'REDE', degradar: false };
      }
    },
    async publicar(texto, link) {
      let r: Response;
      try {
        r = await f(`${base}/${cfg.paginaId}/feed`, {
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ message: texto, link, access_token: cfg.token }), signal: AbortSignal.timeout(t)
        });
      } catch {
        return { tipo: 'incerto' };   // pode ter saído: o próximo passo procura antes de repetir
      }
      const j = (await ler(r)) as { id?: unknown } | null;
      if (r.status === 200 && typeof j?.id === 'string' && POST_ID.test(j.id)) return { tipo: 'ok', postId: j.id };
      if (r.status === 200) return { tipo: 'incerto' };
      const c = classificar(r.status, j);
      return { tipo: 'falha', codigo: c.codigo, degradar: c.degradar };
    },
    async retirar(postId) {
      try {
        const r = await f(`${base}/${postId}`, { method: 'DELETE', headers: auth, signal: AbortSignal.timeout(t) });
        const j = await ler(r);
        if (r.status === 200) return { tipo: 'ok' };
        const c = classificar(r.status, j);
        if (c.inexistente) return { tipo: 'nao_existe' };   // já apagado na página: retirada concluída (A95)
        return { tipo: 'falha', codigo: c.codigo, degradar: c.degradar };
      } catch {
        return { tipo: 'falha', codigo: 'REDE', degradar: false };
      }
    },
    async procurar(codigo) {
      try {
        // published_posts, e não feed: o /feed exige a revisão 'Page Public Content Access' da Meta e dá #10 mesmo com
        // pages_read_engagement no token (conferido em 07/12/2026); published_posts lê os posts da própria página.
        const r = await f(`${base}/${cfg.paginaId}/published_posts?fields=id,message&limit=50`, { headers: auth, signal: AbortSignal.timeout(t) });
        const j = (await ler(r)) as { data?: Array<{ id?: unknown; message?: unknown }> } | null;
        if (r.status !== 200 || !Array.isArray(j?.data)) { const c = classificar(r.status, j); return { tipo: 'falha', codigo: c.codigo, degradar: c.degradar }; }
        // o código no fim de linha ou seguido de espaço: #NUM-12 não pode casar com #NUM-123
        const re = new RegExp(`Código ${codigo.replace(/[^#A-Z0-9-]/g, '')}(?![0-9])`);
        const p = j.data.find((x) => typeof x.message === 'string' && re.test(x.message) && typeof x.id === 'string' && POST_ID.test(x.id));
        return p ? { tipo: 'achado', postId: p.id as string } : { tipo: 'nao_achado' };
      } catch {
        return { tipo: 'falha', codigo: 'REDE', degradar: false };
      }
    }
  };
}
