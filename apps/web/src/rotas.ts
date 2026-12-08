/** Mapa de telas do plano (seção 15.3). Cada tela de negócio entra nos lotes seguintes; aqui só o endereço e o título. */
export interface DefTela {
  padrao: string;
  titulo: string;
}

export const TELAS: DefTela[] = [
  { padrao: '/', titulo: 'Explorar peças' },
  { padrao: '/anuncio/:codigo', titulo: 'Anúncio' },
  { padrao: '/perfil/:id', titulo: 'Perfil do vendedor' },
  { padrao: '/entrar', titulo: 'Entrar' },
  { padrao: '/cadastro', titulo: 'Criar conta' },
  { padrao: '/confirmar', titulo: 'Confirmar' },
  { padrao: '/recuperar', titulo: 'Recuperar acesso' },
  { padrao: '/concluir', titulo: 'Concluir o cadastro' },
  { padrao: '/nova-senha', titulo: 'Senha nova' },
  { padrao: '/reautenticar', titulo: 'Confirmar a senha' },
  { padrao: '/anunciar', titulo: 'Anunciar uma peça' },
  { padrao: '/anunciar/:id', titulo: 'Editar anúncio' },
  { padrao: '/meus-anuncios', titulo: 'Meus anúncios' },
  { padrao: '/favoritos', titulo: 'Favoritos' },
  { padrao: '/negociacoes', titulo: 'Negociações' },
  { padrao: '/avisos', titulo: 'Avisos' },
  { padrao: '/alertas', titulo: 'Radar: seus alertas' },
  { padrao: '/catalogo', titulo: 'Catálogo do dia' },
  { padrao: '/garimpo', titulo: 'Radar de garimpo' },
  { padrao: '/album', titulo: 'Meu álbum' },
  { padrao: '/inspecao/:codigo', titulo: 'Mesa de inspeção' },
  { padrao: '/conta', titulo: 'Conta' },
  { padrao: '/privacidade', titulo: 'Privacidade' },
  { padrao: '/seguranca', titulo: 'Segurança' },
  { padrao: '/conta/seguranca', titulo: 'Segurança' },
  { padrao: '/contestacoes', titulo: 'Contestações' },
  { padrao: '/bloqueios', titulo: 'Bloqueios' },
  { padrao: '/moderacao', titulo: 'Moderação' },
  { padrao: '/admin', titulo: 'Administração' },
  { padrao: '/admin/pessoas', titulo: 'Pessoas cadastradas' },
  { padrao: '/termos', titulo: 'Termos de uso' },
  { padrao: '/politica-de-privacidade', titulo: 'Política de privacidade' },
  { padrao: '/regras', titulo: 'Regras de anúncio' },
  { padrao: '/como-funciona', titulo: 'Como funciona' },
  { padrao: '/planos', titulo: 'Planos' },
  { padrao: '/manutencao', titulo: 'Manutenção' },
];

function casa(padrao: string, caminho: string): boolean {
  const a = padrao.split('/');
  const b = caminho.replace(/\/+$/, '').split('/');
  if (a.length !== b.length) return false;
  return a.every((seg, i) => (seg.startsWith(':') ? Boolean(b[i]) : seg === b[i]));
}

export function acharTela(caminho: string): DefTela | null {
  const limpo = caminho === '' ? '/' : caminho;
  return TELAS.find((t) => casa(t.padrao, limpo)) ?? null;
}

/** Valores dos segmentos `:nome` do padrão, ou null se o caminho não casa. */
export function parametros(padrao: string, caminho: string): Record<string, string> | null {
  if (!casa(padrao, caminho)) return null;
  const a = padrao.split('/');
  const b = caminho.replace(/\/+$/, '').split('/');
  const out: Record<string, string> = {};
  a.forEach((seg, i) => {
    if (seg.startsWith(':')) {
      try {
        out[seg.slice(1)] = decodeURIComponent(b[i] ?? '');
      } catch {
        out[seg.slice(1)] = '';
      }
    }
  });
  return out;
}
