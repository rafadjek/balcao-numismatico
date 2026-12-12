import { describe, expect, it } from 'vitest';
import { pecaDoTitulo } from './peca';
import { FORM_VAZIO, consultaDeMercado } from '../anunciar/regras';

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
  ])('sem palpite: %s', (t) => expect(pecaDoTitulo(t)).toBeNull());

  it('formulário: usa o título só quando os dados da peça estão vazios', () => {
    const f = { ...FORM_VAZIO, titulo: 'Moeda 2000 réis 1935 SOB' };
    expect(consultaDeMercado(f)).toEqual({ tipo: 'moeda', pais: 'Brasil', denominacao: '2000 réis', ano: 1935, conservacao: 'SOB', titulo: f.titulo });
    expect(consultaDeMercado({ ...f, campos: { denominacao: '1000 réis' } })).toBeNull();
    expect(consultaDeMercado({ ...f, replica: 'sim' })).toBeNull();
    expect(consultaDeMercado({ ...f, categoria: 'lote' })).toBeNull();
    expect(consultaDeMercado({ ...f, campos: { certificadora: 'NGC' } })).toBeNull();
  });
});
