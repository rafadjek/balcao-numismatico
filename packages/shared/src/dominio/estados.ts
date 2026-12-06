/**
 * Máquina de estados do anúncio (spec seção 7, plano seção 7).
 *
 * CONTRATO COM O BANCO (L3B): esta função é pura e só diz se um par de estados,
 * um ator e um contexto formam uma transição aceitável. Ela NÃO trava linhas,
 * NÃO confere versão (409 VERSAO_ALTERADA / JA_DECIDIDO), NÃO grava auditoria
 * nem outbox. A transação real (`interno.transicionar`) trava conta e anúncio,
 * monta o `contexto` a partir das linhas travadas e repete as MESMAS regras em
 * SQL; os testes de L3 comparam o SQL com a tabela de pares e os códigos daqui.
 * Quando houver divergência, o ajuste é feito nos dois lados. Código puro, sem
 * módulos do Node: roda no navegador, no Worker e no Node.
 */

export const ESTADOS = [
  'rascunho',
  'pendente',
  'ativo',
  'recusado',
  'pausado',
  'vendido',
  'removido'
] as const;
export type Estado = (typeof ESTADOS)[number];

/** Os 21 pares permitidos (plano seção 7). Os outros 28, inclusive o mesmo estado, dão 409. */
export const TRANSICOES_PERMITIDAS: Readonly<Record<Estado, readonly Estado[]>> = {
  rascunho: ['pendente', 'removido'],
  pendente: ['ativo', 'recusado', 'rascunho', 'removido'],
  ativo: ['pausado', 'pendente', 'vendido', 'removido'],
  recusado: ['rascunho', 'ativo', 'removido'],
  pausado: ['ativo', 'pendente', 'vendido', 'removido'],
  vendido: ['ativo', 'pausado', 'removido'],
  removido: ['ativo']
};

export function parEhPermitido(de: Estado, para: Estado): boolean {
  return TRANSICOES_PERMITIDAS[de].includes(para);
}

export type PapelAtor = 'dono' | 'moderador' | 'admin' | 'sistema';
export interface Ator {
  papel: PapelAtor;
  /** Obrigatório para dono, moderador e admin (confere caso próprio). */
  id?: string;
}

export type OrigemPausa =
  | 'dono'
  | 'inatividade'
  | 'denuncia'
  | 'moderador'
  | 'suspensao'
  | 'exclusao';

/** Pausas que o dono não encerra e que impedem a venda e o link de vendido. */
export const PAUSAS_BLOQUEANTES: readonly OrigemPausa[] = [
  'denuncia',
  'moderador',
  'suspensao',
  'exclusao'
];
const PAUSAS_DO_DONO: readonly OrigemPausa[] = ['dono', 'inatividade'];

export const DIAS_PARA_DESFAZER_VENDA = 7;
export const HORAS_MODERADOR_UNICO = 24;
export const LIMITE_ANUNCIOS_PADRAO = 30;
const MS_DIA = 86_400_000;

export const CAMPOS_SENSIVEIS = [
  'fotos',
  'titulo',
  'descricao',
  'tipo',
  'categoria',
  'campos_dominio',
  'replica',
  'quantidade'
] as const;
export const CAMPOS_NAO_SENSIVEIS = ['preco', 'a_combinar', 'pausa'] as const;

/** Edição sensível = qualquer campo sensível ou campo desconhecido (na dúvida, volta a pendente). */
export function ehEdicaoSensivel(camposAlterados: readonly string[]): boolean {
  const livres = new Set<string>(CAMPOS_NAO_SENSIVEIS);
  return camposAlterados.some((c) => !livres.has(c));
}

export interface ContextoTransicao {
  /** Dono do anúncio (para conferir o ator "dono" e o caso próprio do moderador). */
  donoId?: string;
  contaDonoAtiva?: boolean;
  /** Origens das pausas abertas no momento. */
  pausasAbertas?: readonly OrigemPausa[];
  origemPausa?: OrigemPausa; // ativo -> pausado
  motivo?: string;
  validacaoCompleta?: boolean; // rascunho -> pendente
  checklistOk?: boolean; // pendente -> ativo
  edicaoSensivel?: boolean; // ativo/pausado -> pendente
  edicaoSensivelDesdeAprovacao?: boolean; // pausado -> ativo pelo dono
  confirmacaoExplicita?: boolean; // moderador encerra pausa de denúncia/moderação
  contestacaoProcedente?: boolean;
  /** Quem tomou a decisão anterior (recusa ou remoção) e a data dela. */
  decisorAnteriorId?: string;
  decididoEm?: number;
  existeOutroModeradorApto?: boolean;
  justificativaNova?: boolean;
  removidoPor?: 'dono' | 'moderador' | 'exclusao';
  origemRemocao?: 'exclusao' | 'dono' | 'moderador';
  temHistorico?: boolean; // descarte de rascunho
  vendidoEm?: number;
  compradorConfirmou?: boolean;
  agora?: number; // epoch ms
  ativosMaisPendentes?: number;
  limiteAnuncios?: number;
}

export type CodigoRecusa =
  | 'TRANSICAO_INVALIDA'
  | 'PAPEL_NAO_PERMITIDO'
  | 'NAO_E_DONO'
  | 'CASO_PROPRIO'
  | 'CONTA_INATIVA'
  | 'MOTIVO_OBRIGATORIO'
  | 'ORIGEM_PAUSA_INVALIDA'
  | 'VALIDACAO_INCOMPLETA'
  | 'CHECKLIST_PENDENTE'
  | 'EDICAO_NAO_SENSIVEL'
  | 'EDICAO_SENSIVEL_PENDENTE'
  | 'PAUSA_BLOQUEIA_VENDA'
  | 'PAUSA_SO_MODERADOR'
  | 'PAUSA_EXCLUSAO_BLOQUEIA'
  | 'PAUSA_BLOQUEIA_APROVACAO'
  | 'CONFIRMACAO_EXPLICITA_OBRIGATORIA'
  | 'CONTESTACAO_NAO_PROCEDENTE'
  | 'REMOCAO_NAO_CONTESTAVEL'
  | 'MODERADOR_DIFERENTE_OBRIGATORIO'
  | 'ESPERA_24H'
  | 'JUSTIFICATIVA_OBRIGATORIA'
  | 'PRAZO_DESFAZER_EXPIRADO'
  | 'COMPRADOR_JA_CONFIRMOU'
  | 'DESTINO_DIFERENTE_DO_ANTERIOR'
  | 'LIMITE_ANUNCIOS';

export type ResultadoTransicao =
  | {
      ok: true;
      de: Estado;
      /** Estado final (em desfazer venda, calculado pelas pausas que restam). */
      para: Estado;
      /** Descarte de rascunho sem histórico: apagar a linha de fato. */
      apagarLinha: boolean;
      /** Moderador único: marcar "revisão sem segundo moderador" na auditoria. */
      revisaoUnica: boolean;
      /** A contagem de ativos+pendentes sobe (limite de 30 vale). */
      aumentaContagem: boolean;
    }
  | { ok: false; codigo: CodigoRecusa; http: 403 | 409; mensagem: string };

const recusa = (
  codigo: CodigoRecusa,
  mensagem: string,
  http: 403 | 409 = 409
): ResultadoTransicao => ({ ok: false, codigo, http, mensagem });

const ehMod = (a: Ator) => a.papel === 'moderador' || a.papel === 'admin';
const contaNoLimite = (e: Estado) => e === 'ativo' || e === 'pendente';

export function validarTransicao(
  de: Estado,
  para: Estado,
  ator: Ator,
  ctx: ContextoTransicao = {}
): ResultadoTransicao {
  if (!ESTADOS.includes(de) || !ESTADOS.includes(para) || !parEhPermitido(de, para)) {
    return recusa('TRANSICAO_INVALIDA', `Transição ${de} -> ${para} não existe.`);
  }
  const pausas = ctx.pausasAbertas ?? [];
  const temMotivo = typeof ctx.motivo === 'string' && ctx.motivo.trim().length > 0;
  let destino: Estado = para;
  let apagarLinha = false;
  let revisaoUnica = false;
  let contestacaoQueIsentaLimite = false;

  const exigePapel = (...papeis: PapelAtor[]): ResultadoTransicao | null => {
    if (!papeis.includes(ator.papel)) {
      return recusa('PAPEL_NAO_PERMITIDO', `Papel ${ator.papel} não pode ${de} -> ${para}.`, 403);
    }
    if (ator.papel === 'dono' && (!ator.id || !ctx.donoId || ator.id !== ctx.donoId)) {
      return recusa('NAO_E_DONO', 'Só o dono do anúncio pode fazer isso.', 403);
    }
    if (ehMod(ator) && (!ator.id || (ctx.donoId && ator.id === ctx.donoId))) {
      return recusa('CASO_PROPRIO', 'Ninguém decide sobre anúncio próprio.', 403);
    }
    return null;
  };
  const contaOk = (): ResultadoTransicao | null =>
    ctx.contaDonoAtiva === true ? null : recusa('CONTA_INATIVA', 'Conta do dono não está ativa.');
  const exigeMotivo = (): ResultadoTransicao | null =>
    temMotivo ? null : recusa('MOTIVO_OBRIGATORIO', 'Motivo obrigatório.');

  /** Moderador diferente do que decidiu antes, com a exceção do moderador único. */
  const moderadorDiferente = (): ResultadoTransicao | null => {
    if (!ator.id || !ctx.decisorAnteriorId || ator.id !== ctx.decisorAnteriorId) return null;
    if (ctx.existeOutroModeradorApto !== false) {
      return recusa('MODERADOR_DIFERENTE_OBRIGATORIO', 'Outro moderador deve decidir.', 403);
    }
    const horas = ((ctx.agora ?? 0) - (ctx.decididoEm ?? Number.POSITIVE_INFINITY)) / 3_600_000;
    if (!(horas >= HORAS_MODERADOR_UNICO)) return recusa('ESPERA_24H', 'Aguarde 24 h.');
    if (!ctx.justificativaNova) {
      return recusa('JUSTIFICATIVA_OBRIGATORIA', 'Nova justificativa obrigatória.');
    }
    revisaoUnica = true;
    return null;
  };

  /** Aprovação/reativação por moderador com pausas abertas (seção 7: "Aprovação"). */
  const pausasNaAprovacao = (): ResultadoTransicao | null => {
    if (pausas.includes('suspensao') || pausas.includes('exclusao')) {
      return recusa('PAUSA_BLOQUEIA_APROVACAO', 'Suspensão ou exclusão ainda abertas.');
    }
    if (
      (pausas.includes('denuncia') || pausas.includes('moderador')) &&
      !ctx.confirmacaoExplicita
    ) {
      return recusa('CONFIRMACAO_EXPLICITA_OBRIGATORIA', 'Confirme o encerramento da pausa.');
    }
    return null;
  };

  const remocao = (): ResultadoTransicao | null => {
    if (ator.papel === 'sistema') {
      return ctx.origemRemocao === 'exclusao'
        ? null
        : recusa('PAPEL_NAO_PERMITIDO', 'Sistema só remove por exclusão da conta.', 403);
    }
    const e = exigePapel('dono', 'moderador', 'admin');
    if (e) return e;
    return ehMod(ator) ? exigeMotivo() : null;
  };

  const venda = (): ResultadoTransicao | null =>
    exigePapel('dono') ??
    contaOk() ??
    (pausas.some((p) => PAUSAS_BLOQUEANTES.includes(p))
      ? recusa('PAUSA_BLOQUEIA_VENDA', 'Pausa de denúncia, moderador, suspensão ou exclusão.')
      : null);

  const edicaoSensivel = (): ResultadoTransicao | null =>
    ator.papel === 'sistema' || ator.papel === 'dono'
      ? ((ator.papel === 'dono' ? exigePapel('dono') : null) ??
        (ctx.edicaoSensivel === true
          ? null
          : recusa('EDICAO_NAO_SENSIVEL', 'Só edição sensível volta a pendente.')))
      : recusa('PAPEL_NAO_PERMITIDO', 'Só o dono ou o sistema.', 403);

  let falha: ResultadoTransicao | null = null;
  switch (`${de}>${para}`) {
    case 'rascunho>pendente':
      falha =
        exigePapel('dono') ??
        contaOk() ??
        (ctx.validacaoCompleta ? null : recusa('VALIDACAO_INCOMPLETA', 'Faltam campos, fotos ou declarações.'));
      break;
    case 'rascunho>removido':
      if (ator.papel === 'sistema') {
        falha = ctx.origemRemocao === 'exclusao' ? null : recusa('PAPEL_NAO_PERMITIDO', 'Sistema só remove por exclusão.', 403);
      } else {
        falha = exigePapel('dono');
      }
      apagarLinha = !ctx.temHistorico;
      break;
    case 'pendente>ativo':
      if (ator.papel === 'sistema') {
        // 0420: publicação automática (conta ativa e sem pausa de denúncia, moderação, suspensão ou exclusão).
        falha =
          contaOk() ??
          (pausas.some((p) => p === 'denuncia' || p === 'moderador' || p === 'suspensao' || p === 'exclusao')
            ? recusa('PAUSA_BLOQUEIA_APROVACAO', 'Pausa de denúncia, moderação, suspensão ou exclusão aberta.')
            : null);
        break;
      }
      falha =
        exigePapel('moderador', 'admin') ??
        contaOk() ??
        (ctx.checklistOk ? null : recusa('CHECKLIST_PENDENTE', 'Checklist incompleto.')) ??
        pausasNaAprovacao();
      break;
    case 'pendente>recusado':
      falha = exigePapel('moderador', 'admin') ?? exigeMotivo();
      break;
    case 'pendente>rascunho':
    case 'recusado>rascunho':
      falha = exigePapel('dono');
      break;
    case 'pendente>removido':
    case 'ativo>removido':
    case 'recusado>removido':
    case 'pausado>removido':
    case 'vendido>removido':
      falha = remocao();
      break;
    case 'ativo>pausado': {
      const origem = ctx.origemPausa;
      falha = exigeMotivo();
      if (falha) break;
      if (ator.papel === 'dono') {
        falha = exigePapel('dono') ?? (origem === 'dono' ? null : recusa('ORIGEM_PAUSA_INVALIDA', 'Dono pausa só com origem dono.'));
      } else if (ehMod(ator)) {
        falha = exigePapel('moderador', 'admin') ?? (origem === 'moderador' ? null : recusa('ORIGEM_PAUSA_INVALIDA', 'Moderador pausa com origem moderador.'));
      } else {
        falha =
          origem === 'denuncia' || origem === 'inatividade' || origem === 'suspensao' || origem === 'exclusao'
            ? null
            : recusa('ORIGEM_PAUSA_INVALIDA', 'Origem de pausa do sistema inválida.');
      }
      break;
    }
    case 'ativo>pendente':
    case 'pausado>pendente':
      falha = edicaoSensivel() ?? (ator.papel === 'dono' ? contaOk() : null);
      break;
    case 'ativo>vendido':
    case 'pausado>vendido':
      falha = venda();
      break;
    case 'recusado>ativo':
    case 'removido>ativo': {
      falha = exigePapel('moderador', 'admin') ?? contaOk();
      if (falha) break;
      if (de === 'removido' && ctx.removidoPor !== 'moderador') {
        falha = recusa('REMOCAO_NAO_CONTESTAVEL', 'Só remoção por moderação pode ser restaurada.');
      } else if (!ctx.contestacaoProcedente) {
        falha = recusa('CONTESTACAO_NAO_PROCEDENTE', 'Exige contestação procedente.');
      } else {
        falha = moderadorDiferente() ?? pausasNaAprovacao();
        contestacaoQueIsentaLimite = true;
      }
      break;
    }
    case 'pausado>ativo':
      if (ator.papel === 'dono') {
        falha =
          exigePapel('dono') ??
          contaOk() ??
          (pausas.some((p) => !PAUSAS_DO_DONO.includes(p))
            ? recusa('PAUSA_SO_MODERADOR', 'Só o moderador encerra essa pausa.')
            : null) ??
          (ctx.edicaoSensivelDesdeAprovacao
            ? recusa('EDICAO_SENSIVEL_PENDENTE', 'Edição sensível exige nova aprovação.')
            : null);
      } else {
        falha =
          exigePapel('moderador', 'admin') ??
          contaOk() ??
          (pausas.includes('exclusao')
            ? recusa('PAUSA_EXCLUSAO_BLOQUEIA', 'Só o cancelamento da exclusão encerra essa pausa.')
            : null) ??
          ((pausas.includes('denuncia') || pausas.includes('moderador')) && !ctx.confirmacaoExplicita
            ? recusa('CONFIRMACAO_EXPLICITA_OBRIGATORIA', 'Confirme o encerramento da pausa.')
            : null);
      }
      break;
    case 'vendido>ativo':
    case 'vendido>pausado': {
      falha = exigePapel('dono') ?? contaOk();
      if (falha) break;
      const agora = ctx.agora;
      const vendidoEm = ctx.vendidoEm;
      if (agora === undefined || vendidoEm === undefined || agora - vendidoEm > DIAS_PARA_DESFAZER_VENDA * MS_DIA) {
        falha = recusa('PRAZO_DESFAZER_EXPIRADO', 'Prazo de 7 dias para desfazer a venda terminou.');
      } else if (ctx.compradorConfirmou !== false) {
        falha = recusa('COMPRADOR_JA_CONFIRMOU', 'O comprador já confirmou a compra.');
      } else {
        // Pausas são preservadas: restou alguma -> pausado; senão -> ativo.
        destino = pausas.length > 0 ? 'pausado' : 'ativo';
        if (destino !== para) {
          falha = recusa('DESTINO_DIFERENTE_DO_ANTERIOR', `Desfazer leva a ${destino}.`);
        }
      }
      break;
    }
  }
  if (falha) return falha;

  const aumentaContagem = !contaNoLimite(de) && contaNoLimite(destino);
  if (aumentaContagem && !contestacaoQueIsentaLimite) {
    const limite = ctx.limiteAnuncios ?? LIMITE_ANUNCIOS_PADRAO;
    if ((ctx.ativosMaisPendentes ?? 0) >= limite) {
      return recusa('LIMITE_ANUNCIOS', `Limite de ${limite} anúncios ativos e pendentes.`);
    }
  }
  return { ok: true, de, para: destino, apagarLinha, revisaoUnica, aumentaContagem };
}

/**
 * Visibilidade única (plano seção 7). O banco tem a versão que vale
 * (`interno.anuncio_publico`); esta serve a telas, testes e simuladores.
 */
export function anuncioVisivelAoPublico(
  estado: Estado,
  pausasAbertas: readonly OrigemPausa[],
  contaPodeAparecer: boolean
): boolean {
  if (!contaPodeAparecer) return false;
  if (estado === 'ativo') return pausasAbertas.length === 0;
  if (estado === 'vendido') return !pausasAbertas.some((p) => PAUSAS_BLOQUEANTES.includes(p));
  return false;
}
