import { describe, expect, it } from 'vitest';
import { CONFIRMACAO, acoesPermitidas, limiteDesfazer, temPausaBloqueante, type ItemMeu } from './acoes';

const AGORA = Date.parse('2026-12-02T12:00:00Z');
const base = (p: Partial<ItemMeu>): ItemMeu => ({ estado: 'ativo', atualizado_em: '2026-12-01T12:00:00Z', pausas_abertas: [], decisao_recente: null, ...p });

describe('ações por estado', () => {
  it('rascunho continua ou descarta', () => expect(acoesPermitidas(base({ estado: 'rascunho' }), AGORA)).toEqual(['continuar', 'descartar']));
  it('em análise retira ou remove', () => expect(acoesPermitidas(base({ estado: 'pendente' }), AGORA)).toEqual(['retirar', 'remover']));
  it('ativo pausa, vende e remove', () => expect(acoesPermitidas(base({}), AGORA)).toEqual(['ver', 'pausar', 'vender', 'remover']));
  it('recusado corrige e contesta', () => {
    const r = base({ estado: 'recusado', decisao_recente: { tipo: 'recusa', motivo: 'faltou o verso', em: '2026-12-01T10:00:00Z' } });
    expect(acoesPermitidas(r, AGORA)).toEqual(['corrigir', 'contestar', 'remover']);
  });
  it('pausado pelo dono reativa; pausado pela moderação não', () => {
    const dono = base({ estado: 'pausado', pausas_abertas: [{ origem: 'dono', desde: '2026-12-01T10:00:00Z' }] });
    expect(acoesPermitidas(dono, AGORA)).toEqual(['reativar', 'vender', 'remover']);
    const mod = base({ estado: 'pausado', pausas_abertas: [{ origem: 'moderador', desde: '2026-12-01T10:00:00Z' }] });
    expect(temPausaBloqueante(mod)).toBe(true);
    expect(acoesPermitidas(mod, AGORA)).toEqual(['remover']);
  });
  it('vendida desfaz só em 7 dias', () => {
    const v = base({ estado: 'vendido', atualizado_em: '2026-12-01T12:00:00Z' });
    expect(acoesPermitidas(v, AGORA)).toContain('desfazer');
    expect(limiteDesfazer(v)).toBe(Date.parse('2026-12-08T12:00:00Z'));
    expect(acoesPermitidas(v, Date.parse('2026-12-09T12:00:00Z'))).not.toContain('desfazer');
  });
  it('removido por moderação só contesta; removido pelo dono não tem ação', () => {
    expect(acoesPermitidas(base({ estado: 'removido', decisao_recente: { tipo: 'remocao', motivo: 'x', em: '2026-12-01T10:00:00Z' } }), AGORA)).toEqual(['contestar']);
    expect(acoesPermitidas(base({ estado: 'removido' }), AGORA)).toEqual([]);
  });
  it('remover, descartar e vender pedem confirmação; pausar e reativar não', () => {
    expect(Object.keys(CONFIRMACAO).sort()).toEqual(['descartar', 'remover', 'vender']);
  });
});
