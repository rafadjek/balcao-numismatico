import { describe, expect, it } from 'vitest';
import { IA_CONSENTIMENTO_VERSAO, type SugestaoIa } from '@balcao/shared/dominio';
import { FORM_VAZIO, type Formulario, type TipoCatalogo } from './regras';
import {
  aplicarSugestao,
  camposParaConferencia,
  centroPino,
  moverCaixa,
  consentimentoIaVigente,
  descricaoComLista,
  DESCRICAO_MAX,
  falhaIa,
  linhasSugestao,
  marcadoIa,
  temMarcaIa,
  textoUsosRestantes,
} from './ia';

const CAT: TipoCatalogo[] = [
  {
    tipo: 'moeda',
    rotulo: 'Moeda',
    fotos_minimas: 2,
    campos: [
      { chave: 'pais', rotulo: 'País', tipo: 'texto', obrigatorio: true },
      { chave: 'periodo', rotulo: 'Período', tipo: 'lista', obrigatorio: false, opcoes: ['Império', 'República', 'Plano Real'] },
      { chave: 'denominacao', rotulo: 'Denominação', tipo: 'texto', obrigatorio: true },
      { chave: 'ano', rotulo: 'Ano', tipo: 'numero', obrigatorio: false },
      { chave: 'material', rotulo: 'Material', tipo: 'lista', obrigatorio: true, opcoes: ['prata', 'bronze', 'aço inoxidável'] },
    ],
  },
  { tipo: 'cedula', rotulo: 'Cédula', fotos_minimas: 2, campos: [{ chave: 'pais', rotulo: 'País', tipo: 'texto', obrigatorio: true }] },
];
const SUG: SugestaoIa = {
  tipo: 'moeda',
  titulo: '1 Real 1994 Brasil',
  campos: { pais: 'Brasil', periodo: 'republica', denominacao: '1 Real', ano: 1994, material: 'Aço inox' },
  conservacao: 'MBC',
  pecas: [],
};

describe('consentimento da IA (A52, A59)', () => {
  const item = (acao: 'aceitou' | 'revogou', em: string, versao = IA_CONSENTIMENTO_VERSAO) => ({ tipo: 'ia', versao, acao, em });
  it('vale só o último registro do tipo ia, na versão vigente', () => {
    expect(consentimentoIaVigente([])).toBe(false);
    expect(consentimentoIaVigente([item('aceitou', '2026-12-05T10:00:00Z')])).toBe(true);
    expect(consentimentoIaVigente([item('aceitou', '2026-12-05T10:00:00Z'), item('revogou', '2026-12-05T11:00:00Z')])).toBe(false);
    expect(consentimentoIaVigente([item('aceitou', '2026-12-01T10:00:00Z', 'ia-2026-11-01')])).toBe(false);
    expect(consentimentoIaVigente([{ tipo: 'termos', versao: '2026-12-05', acao: 'aceitou', em: '2026-12-05T10:00:00Z' }])).toBe(false);
  });
});

describe('aplicar a sugestão no formulário (A55)', () => {
  it('preenche tipo, título, campos do catálogo e conservação, e lista o que veio da IA', () => {
    const r = aplicarSugestao(FORM_VAZIO, SUG, CAT);
    expect(r.form.tipo).toBe('moeda');
    expect(r.form.titulo).toBe('1 Real 1994 Brasil');
    expect(r.form.campos).toEqual({ pais: 'Brasil', periodo: 'República', denominacao: '1 Real', ano: '1994' });
    expect(r.form.conservacao).toBe('MBC');
    expect(r.aplicados).toEqual({ tipo: 'moeda', titulo: '1 Real 1994 Brasil', pais: 'Brasil', periodo: 'República', denominacao: '1 Real', ano: '1994', conservacao: 'MBC' });
    expect(r.mantidos).toBe(0);
  });
  it('valor de lista fora das opções não entra (material "Aço inox" não é opção)', () => {
    expect(aplicarSugestao(FORM_VAZIO, SUG, CAT).form.campos.material).toBeUndefined();
    const prata = aplicarSugestao(FORM_VAZIO, { ...SUG, campos: { material: 'PRATA' } }, CAT);
    expect(prata.form.campos.material).toBe('prata');
  });
  it('nunca apaga o que a pessoa já preencheu e conta os campos mantidos', () => {
    const f: Formulario = { ...FORM_VAZIO, tipo: 'moeda', titulo: 'Meu título', campos: { pais: 'Portugal' } };
    const r = aplicarSugestao(f, SUG, CAT);
    expect(r.form.titulo).toBe('Meu título');
    expect(r.form.campos.pais).toBe('Portugal');
    expect(r.form.campos.denominacao).toBe('1 Real');
    expect(r.aplicados.titulo).toBeUndefined();
    expect(r.mantidos).toBe(2);
  });
  it('campo que o tipo não tem fica de fora', () => {
    const r = aplicarSugestao({ ...FORM_VAZIO, tipo: 'cedula' }, SUG, CAT);
    expect(r.form.tipo).toBe('cedula');
    expect(r.form.campos).toEqual({ pais: 'Brasil' });
    expect(r.mantidos).toBe(1); // o tipo sugerido era outro
  });
  it('a marca some quando a pessoa edita o campo', () => {
    const r = aplicarSugestao(FORM_VAZIO, SUG, CAT);
    expect(marcadoIa(r.form, r.aplicados, 'titulo')).toBe(true);
    const editado = { ...r.form, titulo: '1 Real 1994 Brasil, aço' };
    expect(marcadoIa(editado, r.aplicados, 'titulo')).toBe(false);
    expect(temMarcaIa(editado, r.aplicados)).toBe(true);
    expect(marcadoIa(r.form, r.aplicados, 'material')).toBe(false);
  });
  it('conferência leva os campos que vieram da IA; sem esse registro, os preenchidos da lista permitida', () => {
    const r = aplicarSugestao(FORM_VAZIO, SUG, CAT);
    expect(camposParaConferencia(r.form, r.aplicados).sort()).toEqual(['ano', 'conservacao', 'denominacao', 'pais', 'periodo', 'tipo', 'titulo']);
    expect(camposParaConferencia({ ...FORM_VAZIO, tipo: 'moeda', titulo: 'X', campos: { peso: '9' } }, null)).toEqual(['tipo', 'titulo']);
  });
});

describe('painel e lote (A57, A61)', () => {
  it('conservação aparece como estimativa', () => {
    const l = linhasSugestao(SUG);
    expect(l.find((x) => x.campo === 'conservacao')).toEqual({ campo: 'conservacao', rotulo: 'Conservação (estimativa)', valor: 'MBC, muito bem conservada' });
    expect(l.find((x) => x.campo === 'tipo')?.valor).toBe('Moeda');
  });
  it('pino no centro da caixa (0 a 1000 vira fração); caixa nula ou inválida fica sem pino', () => {
    expect(centroPino([100, 200, 300, 600])).toEqual({ x: 0.4, y: 0.2 });
    expect(centroPino(null)).toBeNull();
    expect(centroPino([500, 0, 400, 100])).toBeNull();
    expect(centroPino([0, 0, 1200, 100])).toBeNull();
    // A61: ajustar mantém o tamanho, centra no ponto e nunca sai da imagem
    expect(moverCaixa([100, 200, 300, 600], 0.5, 0.5)).toEqual([400, 300, 600, 700]);
    expect(centroPino(moverCaixa([100, 200, 300, 600], 0.5, 0.5))).toEqual({ x: 0.5, y: 0.5 });
    expect(moverCaixa([100, 200, 300, 600], 0, 1)).toEqual([800, 0, 1000, 400]);
    expect(moverCaixa(null, 0.25, 0.75)).toEqual([690, 190, 810, 310]);
    expect(moverCaixa(null, Number.NaN, 2)).toEqual([880, 440, 1000, 560]);
  });
  it('lista numerada no fim da descrição, sem passar de 2.000 caracteres', () => {
    expect(descricaoComLista('Lote de moedas.', [{ descricao: '1 Real' }, { descricao: '50 centavos' }])).toBe('Lote de moedas.\n\nPeças na foto:\n1. 1 Real\n2. 50 centavos');
    expect(descricaoComLista('', [{ descricao: 'Selo' }])).toBe('Peças na foto:\n1. Selo');
    const longa = 'a'.repeat(1990);
    expect(descricaoComLista(longa, [{ descricao: 'Selo azul' }])).toBe(longa);
    const muitas = Array.from({ length: 20 }, (_, i) => ({ descricao: `${'x'.repeat(110)} ${i}` }));
    expect(descricaoComLista('', muitas).length).toBeLessThanOrEqual(DESCRICAO_MAX);
  });
});

describe('falhas e limites (A51, A58)', () => {
  it('traduz 429, 409 de consentimento, 404, rede e cancelamento', () => {
    const api = (status: number, codigo: string) => ({ tipo: 'api' as const, status, codigo: codigo as never, mensagem: '', requisicaoId: 'r' });
    expect(falhaIa(api(429, 'LIMITE_ATINGIDO'), 'LIMITE')).toEqual({ tipo: 'limite', mensagem: 'LIMITE' });
    expect(falhaIa(api(409, 'CONSENTIMENTO_NECESSARIO'), 'L')?.tipo).toBe('consentimento');
    expect(falhaIa(api(404, 'NAO_ENCONTRADO'), 'L')?.tipo).toBe('foto');
    expect(falhaIa({ tipo: 'rede', mensagem: '' }, 'L')?.tipo).toBe('erro');
    expect(falhaIa({ tipo: 'cancelada' }, 'L')).toBeNull();
  });
  it('usos restantes no singular, plural e zero', () => {
    expect(textoUsosRestantes(3)).toBe('Restam 3 identificações por foto hoje.');
    expect(textoUsosRestantes(1)).toBe('Resta 1 identificação por foto hoje.');
    expect(textoUsosRestantes(0)).toBe('Esta foi a última identificação por foto de hoje.');
  });
});
