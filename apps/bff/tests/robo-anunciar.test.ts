import { describe, expect, it } from 'vitest';
import { ROTAS_M1 } from '@balcao/shared/contratos';
import { filtrarSugestaoIa, filtrarTextoIa, tipoPeloTitulo } from '@balcao/shared/dominio';
import {
  DESCRICAO_MAX, FOTOS_MAX, OP, aposIdentificar, caber, corpoAnuncio, faltando, lerCtx, lerPreco, passoAnunciar, textoAnuncioOk, textoDosCampos, textoFotos,
  textoResumo, tituloDe, type CtxAnunciar, type Passo
} from '../src/robo-anunciar.ts';
import { base64 } from '../src/ia-gemini.ts';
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
    for (const t of ['Cancelar', 'Cancelar anúncio', 'menu', '0', 'Voltar ao menu']) expect(interpretar(t, 'anunciar_texto', {})).toEqual({ tipo: 'anunciar_cancelar' });
    // enquete velha (a conversa expirou): "Cancelar anúncio" só mostra o menu e não é SAIR
    expect(interpretar('Cancelar anúncio', 'inicio', {})).toEqual({ tipo: 'menu', naoEntendi: false });
    expect(ehSair('Cancelar anúncio')).toBe(false);
    // texto de fora com a marca não vira opção falsa
    expect(separarOpcoes(comOpcoes('Busca ⟦Sim|Pix⟧', ['A', 'B']))).toEqual({ texto: 'Busca Sim|Pix', opcoes: ['A', 'B'] });
    expect(separarOpcoes(`Título\n\n${semMarca('⟦Sim|Pix⟧')}`)).toEqual({ texto: 'Título\n\nSim|Pix' });
    expect(interpretar('Mudar texto ou preço', 'anunciar_confirmar', {})).toEqual({ tipo: 'anunciar_passo', texto: 'Mudar texto ou preço' });
    expect(interpretar('', 'anunciar_fotos', {}, false, 'fotos_fim')).toEqual({ tipo: 'midia', midia: 'fotos_fim' });
    expect(interpretar('35', 'anunciar_texto', {})).toEqual({ tipo: 'anunciar_passo', texto: '35' });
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

  it('fotos: 1 foto já basta; Continuar (se o fim do lote não chegou) vai para a IA; Refazer apaga', () => {
    expect(ops({ textos: [textoFotos({ f: [F[0]!] })] })).toEqual([OP.continuar, OP.refazer, OP.cancelar]);
    expect(textoFotos({ f: [F[0]!] })).toContain('Recebi 1 foto.');
    expect(ops({ textos: [textoFotos({ f: [] })] })).toEqual([OP.cancelar, 'Voltar ao menu']);
    expect(textoFotos({ f: F, e: 1 })).toContain('não chegou');
    expect(textoFotos({ f: F, e: 2 })).toContain('espaço para fotos do Balcão está cheio');
    expect(lerCtx({ f: F, e: 2, b: 1 })).toMatchObject({ e: 2, b: 1 });
    expect(lerCtx({ f: F, e: 3 }).e).toBeUndefined();
    expect(resp(passoAnunciar('anunciar_fotos', { f: [] }, 'Continuar')).textos[0]).toContain('pelo menos uma foto');
    expect(passoAnunciar('anunciar_fotos', { f: [F[0]!], e: 1 }, 'Continuar')).toEqual({ acao: 'identificar', contexto: { f: [F[0]] } });
    expect(passoAnunciar('anunciar_fotos', { f: F }, 'pronto').acao).toBe('identificar');
    expect(passoAnunciar('anunciar_fotos', { f: F }, 'Refazer as fotos').acao).toBe('refazer');
  });

  it('sem IA: pede o texto do anúncio; depois o preço na mesma etapa; resumo; Mudar volta ao texto; sem pergunta de título', () => {
    let r = resp(aposIdentificar({ f: F }, null, false));
    expect([r.estado, ops(r)]).toEqual(['anunciar_texto', [OP.refazer, OP.cancelar]]);
    expect(r.textos.at(-1)).toContain('*texto do anúncio*');
    expect(r.textos.join('\n')).not.toMatch(/título/i);
    expect(resp(passoAnunciar(r.estado, r.contexto, '35')).textos[0]).toContain('Primeiro o texto');
    expect(resp(passoAnunciar(r.estado, r.contexto, 'abc')).textos[0]).toContain('de 10 a');
    expect(resp(passoAnunciar(r.estado, r.contexto, 'Cédula antiga, me liga 61 99999 0000')).textos[0]).toContain('não pode ter telefone');
    expect(passoAnunciar(r.estado, r.contexto, 'Refazer as fotos').acao).toBe('refazer');
    r = resp(passoAnunciar(r.estado, r.contexto, 'Cédula 1 Cruzeiro 1944\nBrasil   Estado:  MBC'));
    expect([r.estado, r.contexto.t, r.contexto.m, r.contexto.d, ops(r)]).toEqual(['anunciar_texto', 'cedula', 1, 'Cédula 1 Cruzeiro 1944\nBrasil Estado: MBC', [OP.combinar, OP.refazer, OP.cancelar]]);
    expect(r.textos.at(-1)).toContain('Mande o *valor*');
    // não entendeu: só o motivo e o que é aceito, sem repetir o anúncio (pedido do Rafael, 08/12/2026)
    const caro = resp(passoAnunciar(r.estado, r.contexto, 'caro'));
    expect([caro.estado, caro.textos.length, caro.contexto.d, ops(caro)]).toEqual(['anunciar_texto', 1, r.contexto.d, [OP.combinar, OP.refazer, OP.cancelar]]);
    expect(caro.textos[0]).toContain('Não entendi o valor');
    expect(caro.textos[0]).toContain('Aqui eu aceito');
    expect(caro.textos[0]).not.toContain('Cédula 1 Cruzeiro');
    const fone = resp(passoAnunciar(r.estado, r.contexto, 'Cédula 1 Cruzeiro 1944, me liga 61 99999 0000'));
    expect([fone.textos.length, fone.contexto.d]).toEqual([1, r.contexto.d]);
    expect(fone.textos[0]).toContain('não pode ter telefone');
    r = resp(passoAnunciar(r.estado, r.contexto, 'A combinar'));
    expect([r.estado, r.contexto.p]).toEqual(['anunciar_confirmar', null]);
    expect(ops(r)).toEqual([OP.publicar, OP.mudar, OP.cancelar]);
    // resumo curto: valor e fotos, sem repetir o texto
    expect(r.textos.at(-1)).toContain('*Valor:* A combinar');
    expect(r.textos.at(-1)).not.toContain('Cédula 1 Cruzeiro 1944');
    const errado = resp(passoAnunciar(r.estado, r.contexto, 'hein?'));
    expect([errado.estado, errado.textos.length, ops(errado)]).toEqual(['anunciar_confirmar', 1, [OP.publicar, OP.mudar, OP.cancelar]]);
    expect(errado.textos[0]).toContain('Não entendi');
    expect(errado.textos[0]).not.toContain('*Valor:*');
    expect(faltando(r.contexto)).toEqual([]);
    // Sem pergunta de réplica nem "frente/verso" no resumo (pedido do Rafael, 07/12/2026)
    expect(r.textos.at(-1)).not.toMatch(/Réplica|capa|verso/);
    const volta = resp(passoAnunciar(r.estado, r.contexto, 'Mudar texto ou preço'));
    expect([volta.estado, volta.textos.at(-1)]).toEqual(['anunciar_texto', expect.stringContaining('Valor agora: *A combinar*')]);
    // texto novo com o preço já dado: volta direto ao resumo
    const outro = resp(passoAnunciar(volta.estado, volta.contexto, 'Cédula 2 Cruzeiros 1944 com dobra'));
    expect([outro.estado, outro.contexto.d, outro.contexto.p]).toEqual(['anunciar_confirmar', 'Cédula 2 Cruzeiros 1944 com dobra', null]);
    expect(passoAnunciar(r.estado, r.contexto, 'Publicar').acao).toBe('publicar');
    expect(corpoAnuncio(r.contexto, 1, false)).toMatchObject({ titulo: 'Cédula 1 Cruzeiro 1944', descricao: 'Cédula 1 Cruzeiro 1944\nBrasil Estado: MBC', tipo: 'cedula' });
  });

  it('com a IA: mostra o texto que ela escreveu e pede o preço numa mensagem só; guarda tipo e dados por baixo; dá para apagar', () => {
    const sug = { tipo: 'moeda', titulo: '960 Réis 1868', campos: { pais: 'Brasil', periodo: 'Inventado', ano: 1868 }, pecas: [],
      texto: 'Moeda 960 Réis 1868\nBrasil, Império\nPrata\nEstado: MBC' };
    let r = resp(aposIdentificar({ f: F }, sug as never, true));
    expect(r.contexto).toMatchObject({ t: 'moeda', c: { pais: 'Brasil', ano: 1868 }, g: 1, ia: ['tipo', 'pais', 'ano'], d: sug.texto });
    expect(r.contexto.c).not.toHaveProperty('periodo');   // fora da lista de opções
    expect(r.contexto.m).toBeUndefined();
    // o texto vai sozinho (para copiar e editar) e a pergunta do valor vem na mensagem seguinte, sem explicação do que a IA viu
    expect([r.estado, ops(r), r.textos.length, r.textos[0]]).toEqual(['anunciar_texto', [OP.combinar, OP.refazer, OP.cancelar], 2, sug.texto]);
    expect(r.textos[1]).toMatch(/^Está certo\? Mande o \*valor\*/);
    expect(r.textos[1]).toContain('copie, edite e mande de volta');
    expect(separarOpcoes(r.textos[1] ?? '').texto).not.toMatch(/confira|fotos|lote|\bIA\b/i);
    r = resp(passoAnunciar(r.estado, r.contexto, 'R$ 350,00'));
    expect([r.estado, r.contexto.p]).toEqual(['anunciar_confirmar', 35000]);
    expect(r.textos.at(-1)).not.toMatch(/por baixo|Pelas fotos/);
    expect(ops(r)).toEqual([OP.publicar, OP.mudar, OP.cancelar]);
    expect(corpoAnuncio(r.contexto, 1, false)).toMatchObject({ titulo: 'Moeda 960 Réis 1868', descricao: sug.texto, campos_dominio: { pais: 'Brasil', ano: 1868 } });
    const sem = resp(passoAnunciar(r.estado, r.contexto, 'Apagar os dados da IA'));
    expect([sem.contexto.c, sem.contexto.ia, sem.contexto.t, sem.contexto.g, sem.contexto.d]).toEqual([{}, [], 'moeda', 1, sug.texto]);
    expect(ops(sem)).not.toContain(OP.apagarIa);
    // IA sem texto mas com campos: o texto é montado com eles
    const campos = resp(aposIdentificar({ f: F }, { tipo: 'moeda', campos: { denominacao: '1 Real', ano: 1994, pais: 'Brasil' }, conservacao: 'SOB', pecas: [] } as never, true));
    expect(campos.contexto.d).toBe('Moeda 1 Real 1994\nBrasil\nEstado: SOB');
    // IA rodou e não reconheceu nada: pede o texto
    const nada = resp(aposIdentificar({ f: F }, { campos: {}, pecas: [] } as never, true));
    expect([nada.estado, nada.contexto.g, nada.contexto.d, nada.textos[0]]).toEqual(['anunciar_texto', 1, undefined, expect.stringContaining('Não consegui reconhecer')]);
    // o preço dado antes (fotos novas depois do texto) fica
    expect(resp(aposIdentificar({ f: F, p: 900 }, sug as never, true)).contexto.p).toBe(900);
    // fotos a mais e a IA falhou desta vez: texto, dados e a marca da 1ª rodada ficam (senão a conferência travaria o Publicar)
    const antes: CtxAnunciar = { f: [...F, '33333333-3333-4333-8333-333333333333'], d: sug.texto, t: 'moeda', c: { pais: 'Brasil' }, ia: ['tipo', 'pais'], g: 1, p: 900, q: 2, b: 1 };
    const falhou = resp(aposIdentificar(antes, null, false));
    expect(falhou.contexto).toEqual({ f: antes.f, d: sug.texto, t: 'moeda', c: { pais: 'Brasil' }, ia: ['tipo', 'pais'], g: 1, p: 900, q: 2 });
    expect(falhou.textos[0]).toContain('Juntei as fotos: agora são 3.');
    // a IA respondeu sem reconhecer nada desta vez: o texto anterior fica
    expect(resp(aposIdentificar(antes, { campos: {}, pecas: [] } as never, true)).contexto.d).toBe(sug.texto);
    // a IA rodou antes e agora volta sem tipo: a marca g continua
    expect(resp(aposIdentificar({ f: F, g: 1 }, { campos: {}, pecas: [] } as never, false)).contexto.g).toBe(1);
  });

  it('várias peças nas fotos (IA): vira lote de coleção com a quantidade; "É uma peça só" desfaz', () => {
    const s = { tipo: 'moeda', campos: {}, texto: 'Lote com 3 moedas do Império\n• 960 Réis 1810\n• 80 Réis 1830\n• 40 Réis 1825\nEstado: de BC a MBC', pecas: [
      { n: 1, descricao: '960 Réis 1810', caixa: null }, { n: 2, descricao: '80 Réis 1830', caixa: null },
      { n: 3, descricao: 'Ligue 11 99999-8888 para comprar', caixa: null }, { n: 4, descricao: '40 Réis 1825', caixa: null }
    ] };
    let r = resp(aposIdentificar({ f: F }, s as never, true));
    expect(r.contexto.q).toBe(3);   // a peça com telefone não conta
    expect(r.textos).toEqual([s.texto, expect.not.stringMatching(/lote|peças|avulsa/i)]);
    r = resp(passoAnunciar(r.estado, r.contexto, '120'));
    expect(r.textos.at(-1)).not.toMatch(/Peças|lote|avulsa/);
    expect(ops(r)).not.toContain(OP.umaPeca);   // não aparece, mas escrito ainda vale
    const corpo = corpoAnuncio(r.contexto, 1, true);
    expect(corpo).toMatchObject({ categoria: 'lote_colecao', quantidade: 3, titulo: 'Lote com 3 moedas do Império' });
    expect(ROTAS_M1.find((x) => x.id === 'PUT /meus-anuncios/:id')?.entrada.corpo?.safeParse(corpo).success).toBe(true);
    const uma = resp(passoAnunciar(r.estado, r.contexto, 'É uma peça só'));
    expect([uma.contexto.q, corpoAnuncio(uma.contexto, 1, false).categoria]).toEqual([undefined, 'peca_avulsa']);
    expect(resp(aposIdentificar({ f: F }, { ...s, pecas: s.pecas.slice(0, 1) } as never, true)).contexto.q).toBeUndefined();
  });

  it('texto da IA: linha com preço, raridade ou autenticidade cai, as outras ficam; só no pedido do robô', () => {
    const bruto = { tipo: 'moeda', campos: {}, texto: 'Moeda 1 Real 1994\nBrasil\nPeça rara, ótima oportunidade\nValor de face 1 Real\n\n\n\nEstado: SOB' };
    expect(filtrarSugestaoIa(bruto, { texto: true })?.texto).toBe('Moeda 1 Real 1994\nBrasil\n\nEstado: SOB');
    expect(filtrarSugestaoIa(bruto)?.texto).toBeUndefined();   // pedido do site: sem texto (contrato fechado)
    expect(filtrarTextoIa('Raro')).toBeUndefined();
    expect(filtrarTextoIa('Moeda 1 Real 1994\nPeça raríssima\nEstado: SOB')).toBe('Moeda 1 Real 1994\nEstado: SOB');
    expect(filtrarTextoIa('x'.repeat(2000))).toBeUndefined();   // linha longa demais cai
    expect((filtrarTextoIa(Array.from({ length: 80 }, (_, i) => `Linha número ${i} da lista`).join('\n')) ?? '').length).toBeLessThanOrEqual(900);
    expect(textoAnuncioOk('  abc  \n\n\n\n def ghi jkl ')).toEqual({ ok: true, v: 'abc\n\ndef ghi jkl' });
    expect(textoAnuncioOk('x'.repeat(DESCRICAO_MAX + 1)).ok).toBe(false);
    expect(textoDosCampos(null)).toBeNull();
  });

  it('base64 das fotos (Worker): igual ao do Node, também acima de um pedaço (32 KB)', () => {
    const b = new Uint8Array(100_000).map((_, i) => (i * 31 + 7) % 256);
    expect(base64(b)).toBe(Buffer.from(b).toString('base64'));
    expect(base64(new Uint8Array(0))).toBe('');
  });

  it('título do site: 1ª linha do texto, sem marcador, até 120 letras cortadas numa palavra', () => {
    expect(tituloDe('Moeda 2 Cruzeiros 1945\nBrasil')).toBe('Moeda 2 Cruzeiros 1945');
    expect(tituloDe('\n• Lote com 3 moedas\n• 1 Real')).toBe('Lote com 3 moedas');
    expect(tituloDe('Raro\nmoeda antiga de prata')).toBe('Raro moeda antiga de prata');   // 1ª linha curta demais: usa o texto todo
    const longo = tituloDe(`${'Palavra '.repeat(30)}fim`);
    expect(longo.length).toBeLessThanOrEqual(120);
    expect(longo.endsWith('Palavra')).toBe(true);
  });

  it('o corpo do anúncio passa no contrato do site (PUT /meus-anuncios/:id); 1 foto = anverso; 3 fotos = anverso, reverso e detalhe', () => {
    const x: CtxAnunciar = { f: [...F, '33333333-3333-4333-8333-333333333333'], p: null, d: 'Moeda 960 Reis 1868\nBrasil, Império' };
    const corpo = corpoAnuncio(x, 1, true);
    const rota = ROTAS_M1.find((r) => r.id === 'PUT /meus-anuncios/:id');
    expect(rota?.entrada.corpo?.safeParse(corpo).success).toBe(true);
    expect((corpo.fotos as Array<{ papel: string }>).map((f) => f.papel)).toEqual(['anverso', 'reverso', 'detalhe']);
    expect(corpo).toMatchObject({ tipo: 'moeda', titulo: 'Moeda 960 Reis 1868', declaracao_itens_proibidos: true, preco_centavos: null, replica: false, campos_dominio: {} });
    expect((corpoAnuncio({ f: [F[0]!], d: x.d }, 1, true).fotos as Array<{ papel: string }>).map((f) => f.papel)).toEqual(['anverso']);
    expect(textoResumo(x)).toContain('*Valor:* A combinar');
    // texto com a marca da enquete não vira enquete quando vai sozinho
    expect(separarOpcoes(resp(aposIdentificar({ f: F, d: 'Moeda 1 Real 1994 ⟦A|B⟧', m: 1 }, null, false)).textos.find((t) => t.startsWith('Moeda')) ?? '')).toEqual({ texto: 'Moeda 1 Real 1994 A|B' });
  });

  it('o contexto lido do banco é limpo e o contexto gravado cabe nos 2000 bytes da conversa', () => {
    const lido = lerCtx({ f: [...F, 'nao-e-uuid', ...Array(20).fill(F[0])], t: 'arma', ti: 5, c: { pais: 'Brasil', 'x-y': 'z', o: { a: 1 } }, p: 1.5, g: 2, r: 'sim', e: 3, m: 1, d: 'curto' });
    expect(lido.f).toHaveLength(FOTOS_MAX);
    expect(lido).toEqual({ f: lido.f, c: { pais: 'Brasil' } });
    const cheio: CtxAnunciar = {
      f: Array.from({ length: FOTOS_MAX }, (_, i) => `${String(i).repeat(8)}-1111-4111-8111-111111111111`), t: 'moeda',
      c: { pais: 'P'.repeat(60), denominacao: 'D'.repeat(80), material: 'M'.repeat(60) }, ia: ['tipo', 'pais', 'denominacao', 'material'], g: 1, r: true, p: 123456, q: 20
    };
    const r = resp(passoAnunciar('anunciar_texto', cheio, Array.from({ length: 40 }, () => 'á'.repeat(24)).join('\n')));
    expect(r.estado).toBe('anunciar_confirmar');
    expect(bytesBanco(r.contexto)).toBeLessThanOrEqual(2000);
    expect((r.contexto.d ?? '').length).toBeGreaterThanOrEqual(10);
    expect(bytesBanco(caber({ ...cheio, d: 'é'.repeat(DESCRICAO_MAX) }))).toBeLessThanOrEqual(1900);
  });
});
