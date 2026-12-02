/** Ações de "Meus anúncios" por estado (spec seção 7). O servidor decide de verdade; aqui só escondemos o que não faz sentido. */
import { DIAS_PARA_DESFAZER_VENDA, PAUSAS_BLOQUEANTES, type Estado, type OrigemPausa } from '@balcao/shared/dominio';

export type AcaoId = 'continuar' | 'corrigir' | 'contestar' | 'ver' | 'pausar' | 'reativar' | 'vender' | 'desfazer' | 'retirar' | 'remover' | 'descartar';

export interface ItemMeu {
  estado: Estado;
  atualizado_em: string;
  pausas_abertas: { origem: OrigemPausa; desde: string }[];
  decisao_recente: { tipo: 'recusa' | 'remocao'; motivo: string; em: string } | null;
}

const MS_DIA = 86_400_000;

export const temPausaBloqueante = (i: ItemMeu) => i.pausas_abertas.some((p) => PAUSAS_BLOQUEANTES.includes(p.origem));

/** Até quando dá para desfazer a venda (data ISO), contando a partir da última atualização. */
export function limiteDesfazer(i: ItemMeu): number {
  return new Date(i.atualizado_em).getTime() + DIAS_PARA_DESFAZER_VENDA * MS_DIA;
}

export function acoesPermitidas(i: ItemMeu, agora: number): AcaoId[] {
  switch (i.estado) {
    case 'rascunho':
      return ['continuar', 'descartar'];
    case 'pendente':
      return ['retirar', 'remover'];
    case 'ativo':
      return ['ver', 'pausar', 'vender', 'remover'];
    case 'recusado':
      return ['corrigir', ...(i.decisao_recente?.tipo === 'recusa' ? (['contestar'] as const) : []), 'remover'];
    case 'pausado': {
      const bloq = temPausaBloqueante(i);
      return [...(bloq ? [] : (['reativar', 'vender'] as const)), 'remover'];
    }
    case 'vendido':
      return [...(agora <= limiteDesfazer(i) ? (['desfazer'] as const) : []), 'ver', 'remover'];
    case 'removido':
      return i.decisao_recente?.tipo === 'remocao' ? ['contestar'] : [];
  }
}

export const ROTULO_ACAO: Record<AcaoId, string> = {
  continuar: 'Continuar editando',
  corrigir: 'Corrigir e reenviar',
  contestar: 'Contestar',
  ver: 'Ver no site',
  pausar: 'Pausar',
  reativar: 'Reativar',
  vender: 'Marcar como vendida',
  desfazer: 'Desfazer venda',
  retirar: 'Retirar para editar',
  remover: 'Remover',
  descartar: 'Descartar rascunho',
};

/** Ações que pedem confirmação antes de valer (destrutivas ou difíceis de desfazer). */
export const CONFIRMACAO: Partial<Record<AcaoId, { pergunta: string; botao: string }>> = {
  remover: { pergunta: 'Remover este anúncio? Ele sai do site e não tem volta.', botao: 'Sim, remover' },
  descartar: { pergunta: 'Descartar este rascunho? As fotos e o texto serão apagados.', botao: 'Sim, descartar' },
  vender: { pergunta: 'Marcar como vendida? O anúncio sai da lista do site. Você pode desfazer por 7 dias, se o comprador ainda não confirmou.', botao: 'Sim, marcar como vendida' },
};

export const MOTIVO_PAUSA_DONO = 'Pausado pelo vendedor';

export const TEXTO_PAUSA: Record<OrigemPausa, string> = {
  dono: 'Você pausou este anúncio.',
  inatividade: 'Pausado por falta de confirmação de que a peça ainda está à venda.',
  denuncia: 'Pausado por denúncias. A moderação vai analisar; só ela pode reativar.',
  moderador: 'Pausado pela moderação. Só ela pode reativar.',
  suspensao: 'Pausado porque sua conta está suspensa.',
  exclusao: 'Pausado porque a exclusão da conta está em andamento.',
};
