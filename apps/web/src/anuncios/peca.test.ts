import { describe, expect, it } from 'vitest';
import { pecaDoTitulo } from './peca';
import { FORM_VAZIO, consultaDeMercado, montarCorpo, type TipoCatalogo } from '../anunciar/regras';

describe('peça lida do título (0510)', () => {
  it.each([
    ['Moeda 2000 réis 1935 SOB, Santos Dumont', { pais: 'Brasil', denominacao: '2000 réis', ano: 1935, conservacao: 'SOB' }],
    ['Moeda 2.000 Reis 1888 MBC Brasil Império', { pais: 'Brasil', denominacao: '2000 reis', ano: 1888, conservacao: 'MBC' }],
    ['1 Real 1998 Direitos Humanos flor de cunho', { pais: 'Brasil', denominacao: '1 real', ano: 1998, conservacao: 'FDC' }],
    ['Cédula 50 cruzeiros 1970 FE', { denominacao: '50 cruzeiros', ano: 1970, conservacao: 'FDC' }],
    ['Moeda 500 réis 1850 MBC', { denominacao: '500 réis', ano: 1850, conservacao: 'MBC' }], // pode ser de Portugal
    ['Moeda 50 centavos 1994 muito bem conservada', { denominacao: '50 centavos', ano: 1994, conservacao: 'MBC' }],
  ])('%s', (t, e) => expect(pecaDoTitulo(t)).toEqual(e));

  it.each([
    'Moeda 2000 réis', 'Moeda 2000 réis 1935', 'Moeda Brasil 1935 SOB', '2000 réis 1935 e 1000 réis 1935 SOB', '2000 réis 1934 1935 SOB',
    '2000 réis 1935 SOB/MBC', '2000 réis 1924-1934 SOB', 'Realce 1935 SOB', '100 realidades 1935 SOB', '',
    '2000 réis 1935 sob encomenda', '2000 réis 1935 SOB ENCOMENDA', '1 real 2005 BC 40 anos', '1 real 2005 40 anos do BC', '1 real 2005 40 anos BC', '2000 réis 1935 não é SOB', 'Moeda 2000 réis 1935 quase FC',
  ])('sem palpite: %s', (t) => expect(pecaDoTitulo(t)).toBeNull());

  it('formulário: título completo manda; incompleto deixa os dados como estão; réplica, lote e graduada sem faixa', () => {
    const f = { ...FORM_VAZIO, titulo: 'Moeda 2000 réis 1935 SOB' };
    expect(consultaDeMercado(f)).toEqual({ tipo: 'moeda', pais: 'Brasil', denominacao: '2000 réis', ano: 1935, conservacao: 'SOB', titulo: f.titulo });
    expect(consultaDeMercado({ ...f, tipo: 'moeda', conservacao: 'MBC', campos: { pais: 'Brasil', denominacao: '1000 Réis', ano: '1936' } })).toMatchObject({ denominacao: '2000 réis', ano: 1935, conservacao: 'SOB' });
    expect(consultaDeMercado({ ...f, titulo: 'Moeda de prata', tipo: 'moeda', conservacao: 'MBC', campos: { pais: 'Brasil', denominacao: '1000 Réis', ano: '1936' } })).toMatchObject({ denominacao: '1000 Réis', ano: 1936, conservacao: 'MBC' });
    expect(consultaDeMercado({ ...f, replica: 'sim' })).toBeNull();
    expect(consultaDeMercado({ ...f, categoria: 'lote' })).toBeNull();
    expect(consultaDeMercado({ ...f, campos: { certificadora: 'NGC' } })).toBeNull();
    const cat: TipoCatalogo = { tipo: 'moeda', rotulo: 'Moeda', fotos_minimas: 1, campos: [['pais', 'texto'], ['denominacao', 'texto'], ['ano', 'numero']].map(([chave, tipo]) => ({ chave: chave!, rotulo: chave!, tipo: tipo as 'texto' | 'numero', obrigatorio: false })) };
    expect(montarCorpo(f, cat, 1).campos_dominio).toEqual({ pais: 'Brasil', denominacao: '2000 réis', ano: 1935, conservacao: 'SOB' });
    expect(montarCorpo({ ...f, titulo: 'Moeda Brasil 1935' }, cat, 1).campos_dominio).toEqual({});
  });
});
