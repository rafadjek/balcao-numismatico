import { describe, expect, it } from 'vitest';
import {
  ESTADOS, TRANSICOES_PERMITIDAS, anuncioVisivelAoPublico, ehEdicaoSensivel, validarTransicao,
  type Ator, type ContextoTransicao, type Estado, type OrigemPausa
} from '../src/dominio';

const DONO: Ator = { papel: 'dono', id: 'dono-1' };
const MOD: Ator = { papel: 'moderador', id: 'mod-1' };
const MOD2: Ator = { papel: 'moderador', id: 'mod-2' };
const ADMIN: Ator = { papel: 'admin', id: 'adm-1' };
const SIS: Ator = { papel: 'sistema' };
const AGORA = Date.UTC(2026, 11, 1, 12);
const DIA = 86_400_000;
const HORA = 3_600_000;

const base: ContextoTransicao = {
  donoId: 'dono-1', contaDonoAtiva: true, pausasAbertas: [], motivo: 'motivo', agora: AGORA,
  ativosMaisPendentes: 3
};

/** Um caso feliz para cada um dos 21 pares permitidos. */
const FELIZ: Record<string, [Ator, ContextoTransicao]> = {
  'rascunho>pendente': [DONO, { validacaoCompleta: true }],
  'rascunho>removido': [DONO, { temHistorico: true }],
  'pendente>ativo': [MOD, { checklistOk: true }],
  'pendente>recusado': [MOD, {}],
  'pendente>rascunho': [DONO, {}],
  'pendente>removido': [DONO, {}],
  'ativo>pausado': [DONO, { origemPausa: 'dono' }],
  'ativo>pendente': [DONO, { edicaoSensivel: true }],
  'ativo>vendido': [DONO, {}],
  'ativo>removido': [DONO, {}],
  'recusado>rascunho': [DONO, {}],
  'recusado>ativo': [MOD, { contestacaoProcedente: true, decisorAnteriorId: 'mod-9' }],
  'recusado>removido': [DONO, {}],
  'pausado>ativo': [DONO, { pausasAbertas: ['dono'] }],
  'pausado>pendente': [DONO, { edicaoSensivel: true }],
  'pausado>vendido': [DONO, { pausasAbertas: ['dono'] }],
  'pausado>removido': [DONO, {}],
  'vendido>ativo': [DONO, { vendidoEm: AGORA - DIA, compradorConfirmou: false }],
  'vendido>pausado': [DONO, { vendidoEm: AGORA - DIA, compradorConfirmou: false, pausasAbertas: ['dono'] }],
  'vendido>removido': [DONO, {}],
  'removido>ativo': [MOD, { contestacaoProcedente: true, removidoPor: 'moderador', decisorAnteriorId: 'mod-9' }]
};

const t = (de: Estado, para: Estado, ator: Ator, ctx: ContextoTransicao = {}) =>
  validarTransicao(de, para, ator, { ...base, ...ctx });
const codigo = (r: ReturnType<typeof t>) => (r.ok ? 'OK' : r.codigo);

describe('A16: os 49 pares (21 permitidos, 28 recusados)', () => {
  const todos = ESTADOS.flatMap((de) => ESTADOS.map((para) => [de, para] as const));
  const permitidos = todos.filter(([de, para]) => TRANSICOES_PERMITIDAS[de].includes(para));
  const recusados = todos.filter(([de, para]) => !TRANSICOES_PERMITIDAS[de].includes(para));

  it('7 x 7 = 49, sendo 21 e 28', () => {
    expect(todos).toHaveLength(49);
    expect(permitidos).toHaveLength(21);
    expect(recusados).toHaveLength(28);
    expect(Object.keys(FELIZ).sort()).toEqual(permitidos.map(([a, b]) => `${a}>${b}`).sort());
  });
  it.each(permitidos.map((p) => [`${p[0]}>${p[1]}`, p[0], p[1]] as const))('permitido %s', (chave, de, para) => {
    const [ator, ctx] = FELIZ[chave];
    expect(t(de, para, ator, ctx)).toMatchObject({ ok: true, para });
  });
  it.each(recusados.map((p) => [`${p[0]}>${p[1]}`, p[0], p[1]] as const))('recusado %s -> 409 TRANSICAO_INVALIDA', (_c, de, para) => {
    for (const ator of [DONO, MOD, ADMIN, SIS]) {
      const r = t(de, para, ator, { validacaoCompleta: true, checklistOk: true, contestacaoProcedente: true });
      expect(r).toMatchObject({ ok: false, codigo: 'TRANSICAO_INVALIDA', http: 409 });
    }
  });
});

describe('atores', () => {
  it('papel errado = 403 PAPEL_NAO_PERMITIDO', () => {
    expect(t('rascunho', 'pendente', MOD, { validacaoCompleta: true })).toMatchObject({ codigo: 'PAPEL_NAO_PERMITIDO', http: 403 });
    expect(t('pendente', 'ativo', DONO, { checklistOk: true })).toMatchObject({ codigo: 'PAPEL_NAO_PERMITIDO' });
    expect(t('pendente', 'recusado', SIS)).toMatchObject({ codigo: 'PAPEL_NAO_PERMITIDO' });
    expect(t('ativo', 'vendido', MOD)).toMatchObject({ codigo: 'PAPEL_NAO_PERMITIDO' });
    expect(t('ativo', 'vendido', SIS)).toMatchObject({ codigo: 'PAPEL_NAO_PERMITIDO' });
    expect(t('rascunho', 'removido', MOD)).toMatchObject({ codigo: 'PAPEL_NAO_PERMITIDO' });
  });
  it('dono de outro anúncio ou sem id = NAO_E_DONO', () => {
    expect(t('rascunho', 'pendente', { papel: 'dono', id: 'outro' }, { validacaoCompleta: true })).toMatchObject({ codigo: 'NAO_E_DONO' });
    expect(t('rascunho', 'pendente', { papel: 'dono' }, { validacaoCompleta: true })).toMatchObject({ codigo: 'NAO_E_DONO' });
  });
  it('caso próprio: moderador nunca decide anúncio seu, nem admin', () => {
    const eu: Ator = { papel: 'moderador', id: 'dono-1' };
    expect(t('pendente', 'ativo', eu, { checklistOk: true })).toMatchObject({ codigo: 'CASO_PROPRIO', http: 403 });
    expect(t('pendente', 'recusado', { papel: 'admin', id: 'dono-1' })).toMatchObject({ codigo: 'CASO_PROPRIO' });
  });
  it('admin vale como moderador; sistema só nas transições dele', () => {
    expect(codigo(t('pendente', 'ativo', ADMIN, { checklistOk: true }))).toBe('OK');
    expect(codigo(t('ativo', 'pausado', SIS, { origemPausa: 'denuncia' }))).toBe('OK');
    expect(codigo(t('ativo', 'pendente', SIS, { edicaoSensivel: true }))).toBe('OK');
    expect(codigo(t('ativo', 'removido', SIS, { origemRemocao: 'exclusao' }))).toBe('OK');
    expect(codigo(t('ativo', 'removido', SIS))).toBe('PAPEL_NAO_PERMITIDO');
  });
});

describe('condições', () => {
  it('rascunho -> pendente exige validação completa e conta ativa', () => {
    expect(codigo(t('rascunho', 'pendente', DONO, { validacaoCompleta: false }))).toBe('VALIDACAO_INCOMPLETA');
    expect(codigo(t('rascunho', 'pendente', DONO, { validacaoCompleta: true, contaDonoAtiva: false }))).toBe('CONTA_INATIVA');
  });
  it('pendente -> ativo exige checklist; recusa exige motivo', () => {
    expect(codigo(t('pendente', 'ativo', MOD, { checklistOk: false }))).toBe('CHECKLIST_PENDENTE');
    expect(codigo(t('pendente', 'recusado', MOD, { motivo: '  ' }))).toBe('MOTIVO_OBRIGATORIO');
    expect(codigo(t('pendente', 'recusado', MOD, { motivo: undefined }))).toBe('MOTIVO_OBRIGATORIO');
  });
  it('aprovação com pausa: suspensão e exclusão sempre bloqueiam; denúncia e moderação pedem confirmação', () => {
    for (const p of ['suspensao', 'exclusao'] as OrigemPausa[]) {
      expect(codigo(t('pendente', 'ativo', MOD, { checklistOk: true, pausasAbertas: [p], confirmacaoExplicita: true }))).toBe('PAUSA_BLOQUEIA_APROVACAO');
    }
    for (const p of ['denuncia', 'moderador'] as OrigemPausa[]) {
      expect(codigo(t('pendente', 'ativo', MOD, { checklistOk: true, pausasAbertas: [p] }))).toBe('CONFIRMACAO_EXPLICITA_OBRIGATORIA');
      expect(codigo(t('pendente', 'ativo', MOD, { checklistOk: true, pausasAbertas: [p], confirmacaoExplicita: true }))).toBe('OK');
    }
  });
  it('tipos de pausa: dono com origem dono; moderador com moderador; sistema com as do sistema; motivo sempre', () => {
    expect(codigo(t('ativo', 'pausado', DONO, { origemPausa: 'denuncia' }))).toBe('ORIGEM_PAUSA_INVALIDA');
    expect(codigo(t('ativo', 'pausado', MOD, { origemPausa: 'dono' }))).toBe('ORIGEM_PAUSA_INVALIDA');
    expect(codigo(t('ativo', 'pausado', MOD, { origemPausa: 'moderador' }))).toBe('OK');
    expect(codigo(t('ativo', 'pausado', SIS, { origemPausa: 'dono' }))).toBe('ORIGEM_PAUSA_INVALIDA');
    for (const o of ['denuncia', 'inatividade', 'suspensao', 'exclusao'] as OrigemPausa[]) {
      expect(codigo(t('ativo', 'pausado', SIS, { origemPausa: o }))).toBe('OK');
    }
    expect(codigo(t('ativo', 'pausado', DONO, { origemPausa: 'dono', motivo: '' }))).toBe('MOTIVO_OBRIGATORIO');
  });
  it('edição sensível volta a pendente; não sensível não', () => {
    expect(codigo(t('ativo', 'pendente', DONO, { edicaoSensivel: false }))).toBe('EDICAO_NAO_SENSIVEL');
    expect(codigo(t('pausado', 'pendente', DONO, { edicaoSensivel: false }))).toBe('EDICAO_NAO_SENSIVEL');
    expect(codigo(t('ativo', 'pendente', MOD, { edicaoSensivel: true }))).toBe('PAPEL_NAO_PERMITIDO');
    for (const c of ['fotos', 'titulo', 'descricao', 'tipo', 'campos_dominio', 'replica', 'quantidade']) {
      expect(ehEdicaoSensivel([c]), c).toBe(true);
    }
    expect(ehEdicaoSensivel(['preco'])).toBe(false);
    expect(ehEdicaoSensivel(['preco', 'a_combinar'])).toBe(false);
    expect(ehEdicaoSensivel(['preco', 'titulo'])).toBe(true);
    expect(ehEdicaoSensivel(['campo_novo_desconhecido'])).toBe(true);
  });

  describe('venda e pausas (A21)', () => {
    it.each([['denuncia'], ['moderador'], ['suspensao'], ['exclusao']] as const)('pausado -> vendido com pausa %s = PAUSA_BLOQUEIA_VENDA', (p) => {
      expect(t('pausado', 'vendido', DONO, { pausasAbertas: [p] })).toMatchObject({ ok: false, codigo: 'PAUSA_BLOQUEIA_VENDA', http: 409 });
      expect(codigo(t('pausado', 'vendido', DONO, { pausasAbertas: ['dono', p] }))).toBe('PAUSA_BLOQUEIA_VENDA');
    });
    it('só pausas do dono ou de inatividade deixam vender', () => {
      expect(codigo(t('pausado', 'vendido', DONO, { pausasAbertas: ['dono', 'inatividade'] }))).toBe('OK');
      expect(codigo(t('pausado', 'vendido', DONO, { pausasAbertas: ['inatividade'] }))).toBe('OK');
    });
    it('conta inativa não vende', () => {
      expect(codigo(t('ativo', 'vendido', DONO, { contaDonoAtiva: false }))).toBe('CONTA_INATIVA');
    });
  });

  describe('pausado -> ativo', () => {
    it('dono encerra só a própria pausa e a de inatividade', () => {
      expect(codigo(t('pausado', 'ativo', DONO, { pausasAbertas: ['inatividade'] }))).toBe('OK');
      for (const p of ['denuncia', 'moderador', 'suspensao', 'exclusao'] as OrigemPausa[]) {
        expect(codigo(t('pausado', 'ativo', DONO, { pausasAbertas: [p] }))).toBe('PAUSA_SO_MODERADOR');
        expect(codigo(t('pausado', 'ativo', DONO, { pausasAbertas: ['dono', p] }))).toBe('PAUSA_SO_MODERADOR');
      }
    });
    it('edição sensível desde a aprovação impede o dono de reativar', () => {
      expect(codigo(t('pausado', 'ativo', DONO, { pausasAbertas: ['dono'], edicaoSensivelDesdeAprovacao: true }))).toBe('EDICAO_SENSIVEL_PENDENTE');
    });
    it('moderador: exclusão nunca; denúncia e moderação com confirmação; suspensão com conta reativada', () => {
      expect(codigo(t('pausado', 'ativo', MOD, { pausasAbertas: ['exclusao'], confirmacaoExplicita: true }))).toBe('PAUSA_EXCLUSAO_BLOQUEIA');
      expect(codigo(t('pausado', 'ativo', MOD, { pausasAbertas: ['denuncia'] }))).toBe('CONFIRMACAO_EXPLICITA_OBRIGATORIA');
      expect(codigo(t('pausado', 'ativo', MOD, { pausasAbertas: ['moderador', 'denuncia'], confirmacaoExplicita: true }))).toBe('OK');
      expect(codigo(t('pausado', 'ativo', MOD, { pausasAbertas: ['suspensao'] }))).toBe('OK');
      expect(codigo(t('pausado', 'ativo', MOD, { pausasAbertas: ['suspensao'], contaDonoAtiva: false }))).toBe('CONTA_INATIVA');
    });
  });

  describe('desfazer venda (A21)', () => {
    const v = { vendidoEm: AGORA - 3 * DIA, compradorConfirmou: false };
    it('volta a ativo sem pausa e a pausado se restar pausa (nunca ativo)', () => {
      expect(t('vendido', 'ativo', DONO, v)).toMatchObject({ ok: true, para: 'ativo' });
      expect(t('vendido', 'pausado', DONO, { ...v, pausasAbertas: ['denuncia'] })).toMatchObject({ ok: true, para: 'pausado' });
      expect(codigo(t('vendido', 'ativo', DONO, { ...v, pausasAbertas: ['moderador'] }))).toBe('DESTINO_DIFERENTE_DO_ANTERIOR');
      expect(codigo(t('vendido', 'ativo', DONO, { ...v, pausasAbertas: ['suspensao'] }))).toBe('DESTINO_DIFERENTE_DO_ANTERIOR');
      expect(codigo(t('vendido', 'pausado', DONO, v))).toBe('DESTINO_DIFERENTE_DO_ANTERIOR');
    });
    it('prazo de 7 dias, inclusive o limite', () => {
      expect(codigo(t('vendido', 'ativo', DONO, { ...v, vendidoEm: AGORA - 7 * DIA }))).toBe('OK');
      expect(codigo(t('vendido', 'ativo', DONO, { ...v, vendidoEm: AGORA - 7 * DIA - 1 }))).toBe('PRAZO_DESFAZER_EXPIRADO');
      expect(codigo(t('vendido', 'ativo', DONO, { compradorConfirmou: false }))).toBe('PRAZO_DESFAZER_EXPIRADO');
    });
    it('comprador confirmou, conta suspensa ou em carência, ator errado', () => {
      expect(codigo(t('vendido', 'ativo', DONO, { ...v, compradorConfirmou: true }))).toBe('COMPRADOR_JA_CONFIRMOU');
      expect(codigo(t('vendido', 'ativo', DONO, { vendidoEm: v.vendidoEm }))).toBe('COMPRADOR_JA_CONFIRMOU');
      expect(codigo(t('vendido', 'ativo', DONO, { ...v, contaDonoAtiva: false }))).toBe('CONTA_INATIVA');
      expect(codigo(t('vendido', 'ativo', MOD, v))).toBe('PAPEL_NAO_PERMITIDO');
    });
  });

  describe('moderador diferente e moderador único', () => {
    const rec = { contestacaoProcedente: true, decisorAnteriorId: 'mod-1', decididoEm: AGORA - 30 * HORA };
    it('contestação exige procedente e moderador diferente do que recusou', () => {
      expect(codigo(t('recusado', 'ativo', MOD2, { ...rec, contestacaoProcedente: false }))).toBe('CONTESTACAO_NAO_PROCEDENTE');
      expect(codigo(t('recusado', 'ativo', MOD2, rec))).toBe('OK');
      expect(codigo(t('recusado', 'ativo', MOD, { ...rec, existeOutroModeradorApto: true }))).toBe('MODERADOR_DIFERENTE_OBRIGATORIO');
      expect(codigo(t('recusado', 'ativo', MOD, rec))).toBe('MODERADOR_DIFERENTE_OBRIGATORIO'); // desconhecido = nega
    });
    it('sem outro apto: 24 h e nova justificativa; marca revisão única', () => {
      const solo = { ...rec, existeOutroModeradorApto: false };
      expect(codigo(t('recusado', 'ativo', MOD, { ...solo, decididoEm: AGORA - 23 * HORA, justificativaNova: true }))).toBe('ESPERA_24H');
      expect(codigo(t('recusado', 'ativo', MOD, solo))).toBe('JUSTIFICATIVA_OBRIGATORIA');
      expect(t('recusado', 'ativo', MOD, { ...solo, justificativaNova: true })).toMatchObject({ ok: true, revisaoUnica: true });
      expect(t('recusado', 'ativo', MOD, { ...solo, decididoEm: AGORA - 24 * HORA, justificativaNova: true })).toMatchObject({ ok: true });
    });
    it('caso próprio nunca passa, mesmo sem outro moderador', () => {
      const eu: Ator = { papel: 'moderador', id: 'dono-1' };
      expect(codigo(t('recusado', 'ativo', eu, { ...rec, existeOutroModeradorApto: false, justificativaNova: true }))).toBe('CASO_PROPRIO');
    });
    it('removido -> ativo só para remoção por moderação', () => {
      const r = { ...rec, removidoPor: 'moderador' as const };
      expect(codigo(t('removido', 'ativo', MOD2, r))).toBe('OK');
      expect(codigo(t('removido', 'ativo', MOD2, { ...r, removidoPor: 'dono' }))).toBe('REMOCAO_NAO_CONTESTAVEL');
      expect(codigo(t('removido', 'ativo', MOD2, { ...r, removidoPor: 'exclusao' }))).toBe('REMOCAO_NAO_CONTESTAVEL');
      expect(codigo(t('removido', 'ativo', MOD2, { ...r, removidoPor: undefined }))).toBe('REMOCAO_NAO_CONTESTAVEL');
    });
  });

  describe('remoção e descarte com histórico', () => {
    it('rascunho sem histórico apaga a linha; com histórico vira removido', () => {
      expect(t('rascunho', 'removido', DONO, { temHistorico: false })).toMatchObject({ ok: true, para: 'removido', apagarLinha: true });
      expect(t('rascunho', 'removido', DONO, { temHistorico: true })).toMatchObject({ ok: true, para: 'removido', apagarLinha: false });
      expect(t('rascunho', 'removido', DONO, {})).toMatchObject({ apagarLinha: true });
      expect(t('rascunho', 'removido', SIS, { origemRemocao: 'exclusao', temHistorico: true })).toMatchObject({ ok: true, apagarLinha: false });
    });
    it('outros estados nunca apagam a linha', () => {
      for (const de of ['pendente', 'ativo', 'recusado', 'pausado', 'vendido'] as Estado[]) {
        expect(t(de, 'removido', DONO)).toMatchObject({ ok: true, apagarLinha: false });
      }
    });
    it('moderador remove com motivo; exclusão da conta remove de qualquer estado (menos removido)', () => {
      expect(codigo(t('ativo', 'removido', MOD, { motivo: '' }))).toBe('MOTIVO_OBRIGATORIO');
      expect(codigo(t('ativo', 'removido', MOD))).toBe('OK');
      for (const de of ESTADOS.filter((e) => e !== 'removido')) {
        expect(codigo(t(de, 'removido', SIS, { origemRemocao: 'exclusao' }))).toBe('OK');
      }
    });
  });

  describe('limite de 30 ativos+pendentes (A19)', () => {
    const cheio = { ativosMaisPendentes: 30 };
    it('bloqueia quando a contagem aumenta', () => {
      expect(codigo(t('rascunho', 'pendente', DONO, { validacaoCompleta: true, ...cheio }))).toBe('LIMITE_ANUNCIOS');
      expect(codigo(t('pausado', 'ativo', DONO, { pausasAbertas: ['dono'], ...cheio }))).toBe('LIMITE_ANUNCIOS');
      expect(codigo(t('pausado', 'pendente', DONO, { edicaoSensivel: true, ...cheio }))).toBe('LIMITE_ANUNCIOS');
      expect(codigo(t('vendido', 'ativo', DONO, { vendidoEm: AGORA, compradorConfirmou: false, ...cheio }))).toBe('LIMITE_ANUNCIOS');
    });
    it('não bloqueia quando não aumenta (editar ativo, aprovar pendente, pausar, vender)', () => {
      expect(codigo(t('ativo', 'pendente', DONO, { edicaoSensivel: true, ...cheio }))).toBe('OK');
      expect(codigo(t('pendente', 'ativo', MOD, { checklistOk: true, ...cheio }))).toBe('OK');
      expect(codigo(t('ativo', 'pausado', DONO, { origemPausa: 'dono', ...cheio }))).toBe('OK');
      expect(codigo(t('ativo', 'vendido', DONO, cheio))).toBe('OK');
      expect(codigo(t('pausado', 'vendido', DONO, { pausasAbertas: ['dono'], ...cheio }))).toBe('OK');
      expect(t('vendido', 'pausado', DONO, { vendidoEm: AGORA, compradorConfirmou: false, pausasAbertas: ['dono'], ...cheio })).toMatchObject({ ok: true, aumentaContagem: false });
    });
    it('só a contestação procedente passa de 30', () => {
      const r = { contestacaoProcedente: true, decisorAnteriorId: 'mod-9', ...cheio };
      expect(t('recusado', 'ativo', MOD, r)).toMatchObject({ ok: true, aumentaContagem: true });
      expect(codigo(t('removido', 'ativo', MOD, { ...r, removidoPor: 'moderador' }))).toBe('OK');
    });
    it('limite configurável', () => {
      expect(codigo(t('rascunho', 'pendente', DONO, { validacaoCompleta: true, ativosMaisPendentes: 5, limiteAnuncios: 5 }))).toBe('LIMITE_ANUNCIOS');
    });
  });
});

describe('visibilidade pública (plano seção 7)', () => {
  it('ativo sem pausa aparece; vendido some com pausa de denúncia, moderador, suspensão ou exclusão', () => {
    expect(anuncioVisivelAoPublico('ativo', [], true)).toBe(true);
    expect(anuncioVisivelAoPublico('ativo', ['dono'], true)).toBe(false);
    expect(anuncioVisivelAoPublico('vendido', [], true)).toBe(true);
    expect(anuncioVisivelAoPublico('vendido', ['dono'], true)).toBe(true);
    for (const p of ['denuncia', 'moderador', 'suspensao', 'exclusao'] as OrigemPausa[]) {
      expect(anuncioVisivelAoPublico('vendido', [p], true)).toBe(false);
    }
    expect(anuncioVisivelAoPublico('ativo', [], false)).toBe(false);
    for (const e of ['rascunho', 'pendente', 'recusado', 'pausado', 'removido'] as Estado[]) {
      expect(anuncioVisivelAoPublico(e, [], true)).toBe(false);
    }
  });
});
