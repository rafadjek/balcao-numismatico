/**
 * Página do Facebook (M4, F11): publicação e retirada pela Graph API com o token da PÁGINA.
 * O token só existe aqui (variável FACEBOOK_TOKEN do Pages): nunca vai para o banco, log, erro ou tela.
 * O post leva TODAS as fotos do anúncio (até 10, 0460): cada foto sobe sem publicar (`published=false`, pelo link público e
 * temporário do site) e o post junta as fotos com `attached_media`. Sem foto, vira um post de link (a prévia vem do og:image).
 * Apagar o post apaga as fotos junto (conferido em 07/12/2026 com um post não publicado).
 * O texto leva só título, preço, UF, código e link (A88): nunca telefone, e-mail ou localização exata.
 * Comentário-gatilho (0460): lê os comentários dos posts da página e responde com o link do anúncio, primeiro em particular
 * (Messenger, se a Meta permitir) e, se não der, no próprio comentário.
 */
export type Falha = { tipo: 'falha'; codigo: string; degradar: boolean };
export interface ComentarioFb { id: string; postId: string; texto: string; deId: string | null; em: string }
export interface FacebookPort {
  /** De quem é o token (A90): o id precisa ser o da página configurada. */
  quemSou(): Promise<{ tipo: 'ok'; id: string; nome: string } | Falha>;
  publicar(texto: string, link: string): Promise<{ tipo: 'ok'; postId: string } | { tipo: 'incerto' } | Falha>;
  /** Post com as fotos (1 a 10 URLs públicas). */
  publicarFotos(texto: string, urls: string[]): Promise<{ tipo: 'ok'; postId: string } | { tipo: 'incerto' } | Falha>;
  retirar(postId: string): Promise<{ tipo: 'ok' } | { tipo: 'nao_existe' } | Falha>;
  /** Procura entre os posts recentes da página um que tenha o código do anúncio (resultado incerto, plano 12). */
  procurar(codigo: string): Promise<{ tipo: 'achado'; postId: string } | { tipo: 'nao_achado' } | Falha>;
  /** Comentários de primeiro nível dos posts recentes da página (os mais novos primeiro). */
  comentarios(): Promise<{ tipo: 'ok'; itens: ComentarioFb[] } | Falha>;
  responderPrivado(comentarioId: string, texto: string): Promise<{ tipo: 'ok' } | Falha>;
  responderComentario(comentarioId: string, texto: string): Promise<{ tipo: 'ok' } | Falha>;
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

const HASHTAG_TIPO: Record<string, string> = { moeda: '#moedas', cedula: '#cedulas', selo: '#selos', medalha: '#medalhas' };

/** Texto do post (A88). Sem contato de ninguém: o interessado fala com o vendedor pelo site. */
export function textoPost(a: { titulo: string; preco_formatado: string; uf: string; codigo: string; replica: boolean; tipo?: string; categoria?: string }, link: string): string {
  const lote = a.categoria === 'lote' || a.categoria === 'lote_colecao';
  const tags = ['#numismatica', HASHTAG_TIPO[a.tipo ?? ''], lote ? '#lote' : undefined, '#BalcaoNumismatico'].filter(Boolean).join(' ');
  return [
    a.titulo,
    `${a.preco_formatado} · ${a.uf}${a.replica ? ' · réplica (declarada pelo vendedor)' : ''}`,
    `Código ${a.codigo}`,
    '',
    `Veja as fotos e fale com o vendedor no Balcão Numismático: ${link}`,
    '',
    tags
  ].join('\n').slice(0, 2000);
}

/** Texto da vitrine semanal: um anúncio por linha, com código, preço e link. */
export function textoVitrine(itens: Array<{ codigo: string; titulo: string; preco_formatado: string; categoria?: string; quantidade?: number }>, site: string, hoje: Date): string {
  const dia = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(hoje);
  const linhas = itens.map((i, n) => {
    const lote = (i.categoria === 'lote' || i.categoria === 'lote_colecao') && (i.quantidade ?? 1) > 1 ? ` (lote, ${i.quantidade} peças)` : '';
    return `${n + 1}. ${i.titulo}${lote} · ${i.preco_formatado} · ${site}/anuncio/${i.codigo.replace(/^#/, '')}`;
  });
  return [
    'Vitrine da semana do Balcão Numismático',
    'Destaques e lotes ainda à venda. As fotos seguem a mesma ordem da lista.',
    '',
    ...linhas,
    '',
    `Lista de ${dia}. Toque no link para ver todas as fotos, confirmar se ainda está à venda e falar com o vendedor pelo site.`,
    '',
    '#numismatica #moedas #colecionismo #BalcaoNumismatico'
  ].join('\n').slice(0, 5000);
}

/**
 * Comentário que pede a peça ou o preço ("quero", "tenho interesse", "qual o valor?", "quanto custa?", "ainda tem?").
 * Só frases de quem quer comprar: elogio ("ótimo vendedor") ou conversa ("vi o link") não recebem resposta.
 */
export function comentarioGatilho(texto: string): boolean {
  const t = ` ${texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9?]+/g, ' ')} `;
  // "não quero", "nao tenho interesse": recusa não recebe link
  if (/ (nao|n|nem) (eu )?(quero|tenho interesse|estou interessad|to interessad)/.test(t)) return false;
  // a palavra sozinha: "quanto?", "preço", "valor"
  if (/^ (quanto|qto|preco|valor) ?\?* $/.test(t)) return true;
  return / (eu )?quero[ ?]/.test(t) || / tenho interesse /.test(t) || / interessad[oa] /.test(t)
    || / (qual|quais) (o |e o |seria o )?(valor|preco)/.test(t) || / (quanto|qto) (custa|e|esta|sai|fica)/.test(t) || / (valor|preco) ?\?/.test(t)
    || / ainda (tem|esta disponivel|disponivel)/.test(t) || / (esta |ta )?disponivel ?\?/.test(t) || / como (compro|faco para comprar|faco pra comprar)/.test(t);
}

/** Resposta ao comentário: só o link (nada de contato de ninguém). */
export function textoResposta(alvo: string, site: string): string {
  if (alvo === 'vitrine') {
    return `Olá! Os anúncios da vitrine estão no Balcão Numismático: ${site} . Digite o código (por exemplo #NUM-1234) na busca para ver todas as fotos e falar com o vendedor.`;
  }
  return `Olá! Todas as fotos e a conversa com o vendedor estão no anúncio ${alvo}: ${site}/anuncio/${alvo.replace(/^#/, '')} (o contato é pelo site, com segurança).`;
}

export function criarFacebookGraph(cfg: ConfigFacebook, op: { base?: string; fetch?: typeof fetch; timeoutMs?: number } = {}): FacebookPort {
  const base = op.base ?? GRAPH;
  const f = op.fetch ?? fetch;
  const t = op.timeoutMs ?? 15_000;
  const ler = async (r: Response): Promise<unknown> => { try { return await r.json(); } catch { return null; } };
  // O token vai no corpo (POST) ou no cabeçalho Authorization (GET/DELETE): nunca na URL, para não cair em log de ninguém.
  const auth = { authorization: `Bearer ${cfg.token}` };
  const postar = (caminho: string, campos: Record<string, string>): Promise<Response> => f(`${base}${caminho}`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...campos, access_token: cfg.token }), signal: AbortSignal.timeout(t)
  });
  const falha = async (r: Response): Promise<Falha> => { const c = classificar(r.status, await ler(r)); return { tipo: 'falha', codigo: c.codigo, degradar: c.degradar }; };
  const apagar = async (id: string): Promise<void> => { try { await f(`${base}/${id}`, { method: 'DELETE', headers: auth, signal: AbortSignal.timeout(t) }); } catch { /* melhor esforço */ } };
  const porta: FacebookPort = {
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
        r = await postar(`/${cfg.paginaId}/feed`, { message: texto, link });
      } catch {
        return { tipo: 'incerto' };   // pode ter saído: o próximo passo procura antes de repetir
      }
      const j = (await ler(r)) as { id?: unknown } | null;
      if (r.status === 200 && typeof j?.id === 'string' && POST_ID.test(j.id)) return { tipo: 'ok', postId: j.id };
      if (r.status === 200) return { tipo: 'incerto' };
      const c = classificar(r.status, j);
      return { tipo: 'falha', codigo: c.codigo, degradar: c.degradar };
    },
    async publicarFotos(texto, urls) {
      // Todas as fotos sobem ao mesmo tempo (cada uma leva ~3,5 s; uma por vez, 2 fotos já passavam do tempo do tick, 07/12/2026).
      // A ordem do post é a da lista, não a de chegada.
      const subidas = await Promise.all(urls.slice(0, 10).map(async (url): Promise<{ id: string } | Falha> => {
        let r: Response;
        try {
          r = await postar(`/${cfg.paginaId}/photos`, { url, published: 'false' });
        } catch {
          return { tipo: 'falha', codigo: 'REDE', degradar: false };
        }
        const j = (await ler(r)) as { id?: unknown } | null;
        if (r.status === 200 && typeof j?.id === 'string' && POST_ID.test(j.id)) return { id: j.id };
        const c = classificar(r.status, j);
        return { tipo: 'falha', codigo: c.codigo, degradar: c.degradar };
      }));
      const ids = subidas.flatMap((s) => ('id' in s ? [s.id] : []));
      const erro = subidas.find((s): s is Falha => !('id' in s));
      if (erro) {
        await Promise.all(ids.map(apagar));   // foto solta não fica na página
        return erro;
      }
      if (!ids.length) return { tipo: 'falha', codigo: 'SEM_FOTO', degradar: false };
      const anexos: Record<string, string> = {};
      ids.forEach((id, i) => { anexos[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id }); });
      let r: Response;
      try {
        r = await postar(`/${cfg.paginaId}/feed`, { message: texto, ...anexos });
      } catch {
        return { tipo: 'incerto' };
      }
      const j = (await ler(r)) as { id?: unknown } | null;
      if (r.status === 200 && typeof j?.id === 'string' && POST_ID.test(j.id)) return { tipo: 'ok', postId: j.id };
      if (r.status === 200) return { tipo: 'incerto' };
      for (const id of ids) await apagar(id);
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
    },
    async comentarios() {
      try {
        // Exige pages_read_user_content no token (sem ela: #10 = SEM_PERMISSAO, e a rotina pausa 6 h sem mexer no canal).
        const campos = 'id,comments.filter(toplevel).order(reverse_chronological).limit(25){id,message,from{id},created_time}';
        const r = await f(`${base}/${cfg.paginaId}/published_posts?fields=${encodeURIComponent(campos)}&limit=50`, { headers: auth, signal: AbortSignal.timeout(t) });
        const j = (await ler(r)) as { data?: Array<{ id?: unknown; comments?: { data?: Array<Record<string, unknown>> } }> } | null;
        if (r.status !== 200 || !Array.isArray(j?.data)) { const c = classificar(r.status, j); return { tipo: 'falha', codigo: c.codigo, degradar: c.degradar }; }
        const itens: ComentarioFb[] = [];
        for (const p of j.data) {
          if (typeof p.id !== 'string' || !POST_ID.test(p.id)) continue;
          for (const c of p.comments?.data ?? []) {
            if (typeof c.id !== 'string' || !POST_ID.test(c.id) || typeof c.message !== 'string') continue;
            const de = (c.from as { id?: unknown } | undefined)?.id;
            itens.push({ id: c.id, postId: p.id, texto: c.message.slice(0, 500), deId: typeof de === 'string' ? de : null, em: typeof c.created_time === 'string' ? c.created_time : '' });
          }
        }
        return { tipo: 'ok', itens };
      } catch {
        return { tipo: 'falha', codigo: 'REDE', degradar: false };
      }
    },
    async responderPrivado(comentarioId, texto) {
      try {
        // Resposta privada (Messenger) a um comentário: exige pages_messaging e, para quem não é do app, a revisão da Meta.
        const r = await postar(`/${cfg.paginaId}/messages`, { recipient: JSON.stringify({ comment_id: comentarioId }), message: JSON.stringify({ text: texto }), messaging_type: 'RESPONSE' });
        return r.status === 200 ? { tipo: 'ok' } : await falha(r);
      } catch {
        return { tipo: 'falha', codigo: 'REDE', degradar: false };
      }
    },
    async responderComentario(comentarioId, texto) {
      try {
        const r = await postar(`/${comentarioId}/comments`, { message: texto });
        return r.status === 200 ? { tipo: 'ok' } : await falha(r);
      } catch {
        return { tipo: 'falha', codigo: 'REDE', degradar: false };
      }
    }
  };
  return porta;
}
