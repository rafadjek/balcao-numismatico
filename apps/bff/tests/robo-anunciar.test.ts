import { describe, expect, it } from 'vitest';
import { ROTAS_M1 } from '@balcao/shared/contratos';
import { tipoPeloTitulo } from '@balcao/shared/dominio';
import {
  DESCRICAO_PADRAO, FOTOS_MAX, OP, aposIdentificar, corpoAnuncio, descricaoSugerida, faltando, lerCtx, lerPreco, passoAnunciar, textoFotos, textoResumo,
  type CtxAnunciar, type Passo
} from '../src/robo-anunciar.ts';
import { OPCOES_MENU, TEXTO_MENU, comOpcoes, ehCancelar, ehSair, emAnuncio, interpretar, semMarca, separarOpcoes } from '../src/robo-menu.ts';

const F = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const resp = (p: Passo): { textos: string[]; estado: string; contexto: CtxAnunciar } => {
  if (p.acao !== 'responder') throw new Error(`esperava responder, veio ${p.acao}`);
  return { textos: p.textos, estado: p.estado, contexto: p.contexto as unknown as CtxAnunciar };
};
/** Opções (enquete) da última resposta. */
const ops = (r: { textos: string[] }): string[] => separarOpcoes(r.textos.at(-1) ?? '').opcoes ?? [];
/** Tamanho como o banco mede o contexto (texto do jsonb, com espaço depois de ":" e ","). */
const bytesBanco = (x: unknown): number => { const s = JSON.stringify(x); return new TextEncoder().encode(s).length + (s.match(/[:,]/g)?.length ?? 0); };

describe('robô: opções para tocar (enquete)', () => {
  it('a lista vai no fim do texto e volta separada; com menos de 2 opções não há enquete', () => {
    const t = comOpcoes('Pergunta?', ['Sim', 'Não']);
    expect(separarOpcoes(t)).toEqual({ texto: 'Pergunta?', opcoes: ['Sim', 'Não'] });
    expect(comOpcoes('Só texto', ['Uma'])).toBe('Só texto');
    expect(separarOpcoes('Texto sem lista')).toEqual({ texto: 'Texto sem lista' });
    expect(separarOpcoes(TEXTO_MENU).opcoes).toEqual([...OPCOES_MENU]);
  });
  it('cada opção do menu, tocada, vira o comando certo; os números de antes continuam valendo', () => {
    expect(interpretar('Anunciar uma peça', 'menu', {})).toEqual({ tipo: 'anunciar' });
    expect(interpretar('Buscar peças', 'menu', {})).toEqual({ tipo: 'buscar_pedir' });
    expect(interpretar('Meus anúncios', 'menu', {})).toEqual({ tipo: 'meus' });
    expect(interpretar('Meus alertas', 'menu', {})).toEqual({ tipo: 'alertas' });
    expect(interpretar('Catálogo do dia', 'menu', {})).toEqual({ tipo: 'catalogo', ligar: true });
    expect(interpretar('Ligar meu WhatsApp ao site', 'menu', {})).toEqual({ tipo: 'vincular_ajuda' });
    expect(interpretar('6', 'menu', {})).toEqual({ tipo: 'anunciar' });
    expect(interpretar('Sim, me avise', 'alerta_oferta', { q: '960' })).toEqual({ tipo: 'sim', q: '960' });
    expect(interpretar('Não, obrigado', 'alerta_oferta', { q: '960' })).toEqual({ tipo: 'nao' });
    expect(interpretar('Voltar ao menu', 'buscar', {})).toEqual({ tipo: 'menu', naoEntendi: false });
  });
  it('dentro do anúncio: Cancelar, MENU e 0 desistem; VOLTAR é passo (volta uma etapa); mídia vira aviso', () => {
    expect(emAnuncio('anunciar_fotos')).toBe(true);
    expect(ehCancelar(' cancelar! ')).toBe(true);
    for (const t of ['Cancelar', 'Cancelar anúncio', 'menu', '0', 'Voltar ao menu']) expect(interpretar(t, 'anunciar_preco', {})).toEqual({ tipo: 'anunciar_cancelar' });
    // enquete velha (a conversa expirou): "Cancelar anúncio" só mostra o menu e não é SAIR
    expect(interpretar('Cancelar anúncio', 'inicio', {})).toEqual({ tipo: 'menu', naoEntendi: false });
    expect(ehSair('Cancelar anúncio')).toBe(false);
    // texto de fora com a marca não vira opção falsa
    expect(separarOpcoes(comOpcoes('Busca ⟦Sim|Pix⟧', ['A', 'B']))).toEqual({ texto: 'Busca Sim|Pix', opcoes: ['A', 'B'] });
    expect(separarOpcoes(`Título\n\n${semMarca('⟦Sim|Pix⟧')}`)).toEqual({ texto: 'Título\n\nSim|Pix' });
    expect(interpretar('Voltar', 'anunciar_preco', {})).toEqual({ tipo: 'anunciar_passo', texto: 'Voltar' });
    expect(interpretar('', 'anunciar_fotos', {}, false, 'fotos_fim')).toEqual({ tipo: 'midia', midia: 'fotos_fim' });
    expect(interpretar('35', 'anunciar_preco', {})).toEqual({ tipo: 'anunciar_passo', texto: '35' });
  });
});

describe('robô: conversa do anúncio (sem banco)', () => {
  it('preço: reais, centavos, milhar e A COMBINAR; abaixo de R$ 1,00 ou texto = inválido', () => {
    expect(lerPreco('35')).toBe(3500);
    expect(lerPreco('35,90')).toBe(3590);
    expect(lerPreco('R$ 1.250,00')).toBe(125000);
    expect(lerPreco('1.250')).toBe(125000);
    expect(lerPreco('12.5')).toBe(1250);
    expect(lerPreco('A combinar')).toBeNull();
    for (const t of ['0,50', 'caro', '', '1,2,3', '-5', '99999999999']) expect(lerPreco(t)).toBe('invalido');
  });

  it('tipo pelo título quando a IA não reconheceu', () => {
    expect(tipoPeloTitulo('960 Réis 1868 Império')).toBe('moeda');
    expect(tipoPeloTitulo('Cédula 1 Cruzeiro 1944')).toBe('cedula');
    expect(tipoPeloTitulo('Selo Olho de Boi 30 réis')).toBe('selo');
    expect(tipoPeloTitulo('Medalha comemorativa')).toBe('medalha');
    expect(tipoPeloTitulo('Álbum antigo')).toBe('outro');
  });

  it('fotos: o resumo do lote oferece Continuar só com 2 ou mais; Continuar vai para a IA; Refazer apaga', () => {
    expect(ops({ textos: [textoFotos({ f: [F[0]!] })] })).toEqual([OP.refazer, OP.cancelar]);
    expect(ops({ textos: [textoFotos({ f: F })] })).toEqual([OP.continuar, OP.refazer, OP.cancelar]);
    expect(textoFotos({ f: F, e: 1 })).toContain('não chegou');
    expect(textoFotos({ f: F, e: 2 })).toContain('espaço para fotos do Balcão está cheio');
    expect(lerCtx({ f: F, e: 2 }).e).toBe(2);
    expect(lerCtx({ f: F, e: 3 }).e).toBeUndefined();
    expect(resp(passoAnunciar('anunciar_fotos', { f: [F[0]!] }, 'Continuar')).textos[0]).toContain('pelo menos 2 fotos');
    expect(passoAnunciar('anunciar_fotos', { f: F, e: 1 }, 'Continuar')).toEqual({ acao: 'identificar', contexto: { f: F } });
    expect(passoAnunciar('anunciar_fotos', { f: F }, 'pronto').acao).toBe('identificar');
    expect(passoAnunciar('anunciar_fotos', { f: F }, 'Refazer as fotos').acao).toBe('refazer');
  });

  it('sem IA: título, preço, descrição (Pular = texto padrão), resumo; Voltar recua uma etapa em cada ponto', () => {
    let r = resp(aposIdentificar({ f: F }, null, false));
    expect([r.estado, ops(r)]).toEqual(['anunciar_titulo', [OP.voltar, OP.cancelar]]);
    expect(resp(passoAnunciar(r.estado, r.contexto, 'abc')).textos[0]).toContain('de 5 a 120 letras');
    expect(resp(passoAnunciar(r.estado, r.contexto, 'me liga 61 99999 0000 ok')).textos[0]).toContain('não pode ter telefone');
    expect(resp(passoAnunciar(r.estado, r.contexto, 'Voltar')).estado).toBe('anunciar_fotos');
    r = resp(passoAnunciar(r.estado, r.contexto, 'Cédula 1 Cruzeiro 1944'));
    expect([r.estado, r.contexto.t, ops(r)]).toEqual(['anunciar_preco', 'cedula', [OP.combinar, OP.voltar, OP.cancelar]]);
    expect(resp(passoAnunciar(r.estado, r.contexto, '0,10')).textos[0]).toContain('Não entendi o preço');
    const volta = resp(passoAnunciar(r.estado, r.contexto, 'Voltar'));
    expect([volta.estado, ops(volta)[0]]).toEqual(['anunciar_titulo', OP.usarTitulo]);
    r = resp(passoAnunciar(r.estado, r.contexto, 'A combinar'));
    expect([r.estado, r.contexto.p, ops(r)]).toEqual(['anunciar_descricao', null, [OP.pular, OP.voltar, OP.cancelar]]);
    expect(resp(passoAnunciar(r.estado, r.contexto, 'Voltar')).estado).toBe('anunciar_preco');
    r = resp(passoAnunciar(r.estado, r.contexto, 'Pular'));
    expect([r.estado, r.contexto.d]).toEqual(['anunciar_confirmar', DESCRICAO_PADRAO]);
    expect(ops(r)).toEqual([OP.publicar, OP.voltar, OP.cancelar]);
    expect(faltando(r.contexto)).toEqual([]);
    // Sem pergunta de réplica nem "frente/verso" no resumo (pedido do Rafael, 07/12/2026)
    expect(r.textos.at(-1)).not.toMatch(/Réplica|capa|verso/);
    expect(resp(passoAnunciar(r.estado, r.contexto, 'Voltar')).estado).toBe('anunciar_descricao');
    expect(passoAnunciar(r.estado, r.contexto, 'Publicar').acao).toBe('publicar');
  });

  it('com a IA: guarda tipo e dados por baixo, oferece o título dela e a descrição sugerida; dá para apagar o que ela pôs', () => {
    let r = resp(aposIdentificar({ f: F }, { tipo: 'moeda', titulo: '960 Réis 1868 Império', campos: { pais: 'Brasil', periodo: 'Inventado', ano: 1868 } } as never, true));
    expect(r.contexto).toMatchObject({ t: 'moeda', s: '960 Réis 1868 Império', c: { pais: 'Brasil', ano: 1868 }, g: 1, ia: ['tipo', 'pais', 'ano'] });
    expect(r.contexto.c).not.toHaveProperty('periodo');   // fora da lista de opções
    expect([r.estado, ops(r)]).toEqual(['anunciar_titulo', [OP.usarTitulo, OP.voltar, OP.cancelar]]);
    expect(r.textos.join('\n')).toContain('a IA sugeriu');
    r = resp(passoAnunciar(r.estado, r.contexto, 'Usar este título'));
    expect([r.contexto.ti, r.contexto.ia]).toEqual(['960 Réis 1868 Império', ['tipo', 'pais', 'ano', 'titulo']]);
    r = resp(passoAnunciar(r.estado, r.contexto, '35'));
    expect(ops(r)[0]).toBe(OP.usarDescricao);
    expect(descricaoSugerida(r.contexto)).toBe('Moeda. País: Brasil. Ano: 1868. Estado de conservação conforme as fotos.');
    r = resp(passoAnunciar(r.estado, r.contexto, 'Usar a descrição sugerida'));
    expect(r.contexto.d).toContain('País: Brasil');
    expect(r.textos.at(-1)).toContain('a IA também preencheu');
    expect(ops(r)).toContain(OP.apagarIa);
    const sem = resp(passoAnunciar(r.estado, r.contexto, 'Apagar os dados da IA'));
    expect([sem.contexto.c, sem.contexto.ia, sem.contexto.t, sem.contexto.g]).toEqual([{}, [], 'moeda', 1]);
    expect(ops(sem)).not.toContain(OP.apagarIa);
    const nada = resp(aposIdentificar({ f: F }, { campos: {} } as never, true));
    expect([nada.estado, nada.contexto.g, nada.textos[0]]).toEqual(['anunciar_titulo', 1, expect.stringContaining('não reconheceu')]);
  });

  it('várias peças na foto (IA): avisa a lista, vira lote de coleção com a quantidade, descrição com as peças; "É uma peça só" desfaz', () => {
    const s = { tipo: 'moeda', titulo: 'Lote de moedas do Império', campos: {}, pecas: [
      { n: 1, descricao: '960 Réis 1810', caixa: [0, 0, 500, 500] }, { n: 2, descricao: '80 Réis 1830', caixa: [0, 500, 500, 1000] },
      { n: 3, descricao: 'Ligue 11 99999-8888 para comprar', caixa: null }, { n: 4, descricao: '40 Réis 1825', caixa: null }
    ] };
    let r = resp(aposIdentificar({ f: F }, s as never, true));
    expect(r.contexto).toMatchObject({ q: 3, lp: '1. 960 Réis 1810\n2. 80 Réis 1830\n3. 40 Réis 1825' });   // a peça com telefone sai
    expect(r.textos.join('\n')).toContain('a IA viu *3 peças*');
    r = resp(passoAnunciar(r.estado, r.contexto, 'Usar este título'));
    r = resp(passoAnunciar(r.estado, r.contexto, '120'));
    expect(ops(r)).toContain(OP.usarDescricao);
    expect(descricaoSugerida(r.contexto)).toContain('Peças na foto:\n1. 960 Réis 1810');
    r = resp(passoAnunciar(r.estado, r.contexto, 'Pular'));
    expect(r.contexto.d).toContain('3. 40 Réis 1825');
    expect(r.textos.at(-1)).toContain('*Peças:* 3 (lote de coleção)');
    expect(ops(r)).toContain(OP.umaPeca);
    const corpo = corpoAnuncio(r.contexto, 1, true);
    expect(corpo).toMatchObject({ categoria: 'lote_colecao', quantidade: 3 });
    expect(ROTAS_M1.find((x) => x.id === 'PUT /meus-anuncios/:id')?.entrada.corpo?.safeParse(corpo).success).toBe(true);
    const uma = resp(passoAnunciar(r.estado, r.contexto, 'É uma peça só'));
    expect([uma.contexto.q, corpoAnuncio(uma.contexto, 1, false).categoria]).toEqual([undefined, 'peca_avulsa']);
    expect(uma.contexto.d).not.toContain('Lote');   // a descrição sugerida deixa de falar em lote
    // uma peça só: nada de lote
    expect(resp(aposIdentificar({ f: F }, { ...s, pecas: s.pecas.slice(0, 1) } as never, true)).contexto.q).toBeUndefined();
  });

  it('o corpo do anúncio passa no contrato do site (PUT /meus-anuncios/:id) e as fotos levam anverso, reverso e detalhe', () => {
    const x: CtxAnunciar = { f: [...F, '33333333-3333-4333-8333-333333333333'], ti: 'Moeda 960 Reis 1868', p: null, d: DESCRICAO_PADRAO };
    const corpo = corpoAnuncio(x, 1, true);
    const rota = ROTAS_M1.find((r) => r.id === 'PUT /meus-anuncios/:id');
    expect(rota?.entrada.corpo?.safeParse(corpo).success).toBe(true);
    expect((corpo.fotos as Array<{ papel: string }>).map((f) => f.papel)).toEqual(['anverso', 'reverso', 'detalhe']);
    expect(corpo).toMatchObject({ tipo: 'moeda', declaracao_itens_proibidos: true, preco_centavos: null, replica: false, campos_dominio: {} });
    expect(textoResumo(x)).toContain('*Preço:* A combinar');
  });

  it('o contexto lido do banco é limpo e o contexto gravado cabe nos 2000 bytes da conversa', () => {
    const lido = lerCtx({ f: [...F, 'nao-e-uuid', ...Array(20).fill(F[0])], t: 'arma', ti: 5, c: { pais: 'Brasil', 'x-y': 'z', o: { a: 1 } }, p: 1.5, g: 2, r: 'sim', e: 3 });
    expect(lido.f).toHaveLength(FOTOS_MAX);
    expect(lido).toEqual({ f: lido.f, c: { pais: 'Brasil' } });
    const cheio: CtxAnunciar = {
      f: Array.from({ length: FOTOS_MAX }, (_, i) => `${String(i).repeat(8)}-1111-4111-8111-111111111111`), t: 'moeda', ti: 'T'.repeat(120), s: 'S'.repeat(120),
      c: { pais: 'P'.repeat(60), denominacao: 'D'.repeat(80), material: 'M'.repeat(60) }, ia: ['tipo', 'titulo', 'pais', 'denominacao', 'material'], g: 1, r: true, p: 123456
    };
    const r = resp(passoAnunciar('anunciar_descricao', cheio, 'á'.repeat(500)));
    expect(r.estado).toBe('anunciar_confirmar');
    expect(bytesBanco(r.contexto)).toBeLessThanOrEqual(2000);
    expect((r.contexto.d ?? '').length).toBeGreaterThanOrEqual(10);
  });
});
