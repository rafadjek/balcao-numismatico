import { describe, expect, it } from 'vitest';
import { CorpoCompletoTeste } from './regras-contrato';
import { FORM_VAZIO, campoDaTela, etapaDoErro, lerNumero, montarCorpo, precoCentavos, textoPrecoPorPeca, tipoFinal, validarDescricao, validarFotos, validarPeca, validarPrecoEtapa, validarTudo, type Formulario, type TipoCatalogo } from './regras';

const MOEDA: TipoCatalogo = {
  tipo: 'moeda',
  rotulo: 'Moeda',
  fotos_minimas: 2,
  campos: [
    { chave: 'pais', rotulo: 'País', tipo: 'texto', obrigatorio: true },
    { chave: 'peso', rotulo: 'Peso', tipo: 'numero', obrigatorio: false, unidade: 'g' },
    { chave: 'material', rotulo: 'Material', tipo: 'lista', obrigatorio: true, opcoes: ['prata', 'bronze'] },
  ],
};
const ID_A = 'a0000000-0000-4000-8000-000000000011';
const ID_B = 'a0000000-0000-4000-8000-000000000012';
const ok = (papel: 'anverso' | 'reverso' | 'detalhe', id: string) => ({ chave: id, papel, estado: 'ok' as const, id });
const BOM: Formulario = {
  ...FORM_VAZIO,
  fotos: [ok('anverso', ID_A), ok('reverso', ID_B)],
  tipo: 'moeda',
  titulo: 'Moeda Brasil 1000 réis 1925 prata',
  descricao: 'Pátina natural e leves marcas de uso.',
  replica: 'nao',
  campos: { pais: 'Brasil', peso: '9,5', material: 'prata' },
  precoModo: 'valor',
  preco: '25,90',
  declaracao: true,
};

describe('lerNumero', () => {
  it('aceita vírgula ou ponto e até 2 casas', () => {
    expect(lerNumero('9,5')).toBe(9.5);
    expect(lerNumero('28')).toBe(28);
    expect(lerNumero(' 9.05 ')).toBe(9.05);
  });
  it('recusa letras, vazio e 3 casas', () => {
    for (const x of ['', 'abc', '9,555', '-3', '1e3']) expect(lerNumero(x)).toBeNull();
  });
});

describe('fotos', () => {
  it('pede pelo menos uma foto (ou o mínimo do tipo), sem falar em frente ou verso', () => {
    const e = validarFotos(FORM_VAZIO);
    expect(e['fotos.geral']).toMatch(/uma foto/);
    expect(e['fotos.geral']).not.toMatch(/frente|verso/i);
    expect(validarFotos({ ...BOM, fotos: [ok('anverso', ID_A)] })['fotos.geral']).toBeUndefined();
    expect(validarFotos({ ...BOM, fotos: [ok('anverso', ID_A)] }, MOEDA)['fotos.geral']).toMatch(/Falta 1 foto/);
  });
  it('bloqueia enquanto envia', () => {
    const e = validarFotos({ ...BOM, fotos: [{ chave: 'x', papel: 'anverso', estado: 'enviando' }, ok('reverso', ID_B)] });
    expect(e['fotos.geral']).toBeTruthy();
  });
  it('passa com as duas fotos prontas', () => {
    expect(validarFotos(BOM, MOEDA)).toEqual({});
  });
});

describe('peça', () => {
  it('formulário bom não tem erro', () => {
    expect(validarPeca(BOM)).toEqual({});
  });
  it('só o título é pedido (07/12/2026): tipo, país, denominação e réplica não dão erro', () => {
    expect(Object.keys(validarPeca({ ...FORM_VAZIO }))).toEqual(['titulo']);
    expect(validarPeca({ ...BOM, tipo: '', campos: {}, replica: '' })).toEqual({});
  });
  it('lote antigo: quantidade válida segue; inválida vira peça avulsa e não trava a etapa', () => {
    expect(validarPeca({ ...BOM, categoria: 'lote', quantidade: '1' })).toEqual({});
    const ok = montarCorpo({ ...BOM, categoria: 'lote', quantidade: '12' }, MOEDA, 1);
    expect([ok.categoria, ok.quantidade]).toEqual(['lote', 12]);
    for (const quantidade of ['1', '10000', 'abc']) {
      const c = montarCorpo({ ...BOM, categoria: 'lote', quantidade }, MOEDA, 1);
      expect([c.categoria, c.quantidade]).toEqual(['peca_avulsa', 1]);
    }
  });
  it('barra telefone e link no texto (o filtro vem do pacote compartilhado)', () => {
    expect(validarDescricao({ ...BOM, descricao: ['Me chame no (11)', ' 9123', '4-5678 para combinar'].join('') }).descricao).toBeTruthy();
    expect(validarPeca({ ...BOM, titulo: 'Moeda antiga www.exemplo.com.br barata' }).titulo).toBeTruthy();
  });
  it('tipo pelo título; sem pista, fica o da IA ou "outro"', () => {
    expect(tipoFinal({ tipo: '', titulo: 'Cédula 1 cruzeiro 1944' })).toBe('cedula');
    expect(tipoFinal({ tipo: 'moeda', titulo: 'Peça antiga do avô' })).toBe('moeda');
    expect(tipoFinal({ tipo: '', titulo: 'Peça antiga do avô' })).toBe('outro');
  });
  it('dado da peça que não serve (vindo da IA) fica fora do corpo em silêncio', () => {
    const c = montarCorpo({ ...BOM, campos: { ...BOM.campos, peso: 'pesada' } }, MOEDA, 1);
    expect(c.campos_dominio).not.toHaveProperty('peso');
  });
});

describe('preço (R8)', () => {
  it('mínimo R$ 1,00; menos disso é recusado', () => {
    expect(validarPrecoEtapa({ ...BOM, preco: '0,99' }).preco).toMatch(/R\$ 1,00/);
    expect(validarPrecoEtapa({ ...BOM, preco: '0' }).preco).toBeTruthy();
    expect(validarPrecoEtapa({ ...BOM, preco: '1,00' })).toEqual({});
  });
  it('"a combinar" dispensa o valor', () => {
    expect(validarPrecoEtapa({ ...BOM, precoModo: 'combinar', preco: '' })).toEqual({});
    expect(precoCentavos({ ...BOM, precoModo: 'combinar' })).toBeNull();
  });
  it('sem escolha pede a escolha; texto solto não é valor', () => {
    expect(validarPrecoEtapa({ ...BOM, precoModo: '' }).precoModo).toBeTruthy();
    expect(validarPrecoEtapa({ ...BOM, preco: 'barato' }).preco).toMatch(/25,90/);
  });
  it('preço por peça de lote é rotulado e sem margem', () => {
    const t = textoPrecoPorPeca({ ...BOM, categoria: 'lote', quantidade: '2', preco: '25,00' });
    expect(t).toBe('R$ 12,50 por peça (preço total ÷ 2)');
    expect(t).not.toMatch(/margem|lucro|revenda/i);
    expect(textoPrecoPorPeca(BOM)).toBeNull();
  });
});

describe('validarTudo e montagem do corpo', () => {
  it('sem a declaração não envia', () => {
    expect(validarTudo({ ...BOM, declaracao: false }, MOEDA).declaracao).toBeTruthy();
    expect(validarTudo(BOM, MOEDA)).toEqual({});
  });
  it('o corpo do PUT passa pelo contrato congelado', () => {
    const corpo = montarCorpo(BOM, MOEDA, 3);
    expect(corpo.preco_centavos).toBe(2590);
    expect(corpo.campos_dominio).toEqual({ pais: 'Brasil', peso: 9.5, material: 'prata' });
    expect(corpo.fotos.map((f) => f.papel)).toEqual(['anverso', 'reverso']);
    expect(CorpoCompletoTeste.safeParse(corpo).success).toBe(true);
  });
  it('a combinar vai como preço nulo; réplica sim vira true', () => {
    const corpo = montarCorpo({ ...BOM, precoModo: 'combinar', replica: 'sim', conservacao: 'MBC' }, MOEDA, 1);
    expect(corpo.preco_centavos).toBeNull();
    expect(corpo.replica).toBe(true);
    expect(corpo.campos_dominio.conservacao).toBe('MBC');
    expect(CorpoCompletoTeste.safeParse(corpo).success).toBe(true);
  });
});

describe('erros do servidor viram erros de campo e etapa', () => {
  it('traduz as chaves do contrato', () => {
    expect(campoDaTela('corpo.titulo')).toBe('titulo');
    expect(campoDaTela('campos_dominio.pais')).toBe('campo.pais');
    expect(campoDaTela('preco_centavos')).toBe('preco');
  });
  it('acha a etapa de cada chave', () => {
    expect(etapaDoErro('fotos.anverso')).toBe(1);
    expect(etapaDoErro('titulo')).toBe(1);
    expect(etapaDoErro('campo.pais')).toBe(1);
    expect(etapaDoErro('descricao')).toBe(2);
    expect(etapaDoErro('preco')).toBe(2);
    expect(etapaDoErro('declaracao')).toBe(3);
  });
});
