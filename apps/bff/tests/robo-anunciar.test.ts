import { describe, expect, it } from 'vitest';
import { ROTAS_M1 } from '@balcao/shared/contratos';
import {
  DESCRICAO_PADRAO, FOTOS_MAX, aposIdentificar, corpoAnuncio, faltando, lerCtx, lerPreco, lerTipo, passoAnunciar, textoResumo, type CtxAnunciar, type Passo
} from '../src/robo-anunciar.ts';
import { TEXTO_MENU, ehCancelar, emAnuncio, interpretar } from '../src/robo-menu.ts';

const F = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const resp = (p: Passo): { textos: string[]; estado: string; contexto: CtxAnunciar } => {
  if (p.acao !== 'responder') throw new Error(`esperava responder, veio ${p.acao}`);
  return { textos: p.textos, estado: p.estado, contexto: p.contexto as unknown as CtxAnunciar };
};
/** Tamanho como o banco mede o contexto (texto do jsonb, com espaço depois de ":" e ","). */
const bytesBanco = (x: unknown): number => { const s = JSON.stringify(x); return new TextEncoder().encode(s).length + (s.match(/[:,]/g)?.length ?? 0); };

describe('robô: opção 6 no menu', () => {
  it('6, ANUNCIAR e VENDER abrem o anúncio; o menu mostra a opção', () => {
    for (const t of ['6', 'anunciar', 'Anunciar uma peça', 'vender']) expect(interpretar(t, 'menu', {})).toEqual({ tipo: 'anunciar' });
    expect(TEXTO_MENU).toContain('*6* Anunciar uma peça');
  });
  it('dentro do anúncio: CANCELAR, MENU e 0 desistem; mídia vira aviso; o resto é resposta do passo', () => {
    expect(emAnuncio('anunciar_fotos')).toBe(true);
    expect(emAnuncio('menu')).toBe(false);
    expect(ehCancelar(' cancelar! ')).toBe(true);
    for (const t of ['Cancelar', 'menu', '0', 'voltar']) expect(interpretar(t, 'anunciar_preco', {})).toEqual({ tipo: 'anunciar_cancelar' });
    expect(interpretar('', 'anunciar_fotos', {}, false, 'video')).toEqual({ tipo: 'midia', midia: 'video' });
    expect(interpretar('35', 'anunciar_preco', {})).toEqual({ tipo: 'anunciar_passo', texto: '35' });
    expect(interpretar('1', 'anunciar_tipo', {})).toEqual({ tipo: 'anunciar_passo', texto: '1' });
    expect(interpretar('', 'menu', {}, false, 'audio')).toEqual({ tipo: 'midia', midia: 'audio' });
  });
});

describe('robô: conversa do anúncio (sem banco)', () => {
  it('preço: reais, centavos, milhar e A COMBINAR; abaixo de R$ 1,00 ou texto = inválido', () => {
    expect(lerPreco('35')).toBe(3500);
    expect(lerPreco('35,90')).toBe(3590);
    expect(lerPreco('R$ 1.250,00')).toBe(125000);
    expect(lerPreco('1.250')).toBe(125000);
    expect(lerPreco('12.5')).toBe(1250);
    expect(lerPreco('a combinar')).toBeNull();
    for (const t of ['0,50', 'caro', '', '1,2,3', '-5', '99999999999']) expect(lerPreco(t)).toBe('invalido');
    expect(lerTipo('2')).toBe('cedula');
    expect(lerTipo('Moeda')).toBe('moeda');
    expect(lerTipo('7')).toBeNull();
  });

  it('PRONTO com menos de 2 fotos pede mais; com 2 vai para a identificação', () => {
    expect(resp(passoAnunciar('anunciar_fotos', { f: [F[0]!] }, 'pronto')).textos[0]).toContain('pelo menos 2 fotos');
    expect(passoAnunciar('anunciar_fotos', { f: F }, 'PRONTO')).toEqual({ acao: 'identificar', contexto: { f: F } });
    expect(resp(passoAnunciar('anunciar_fotos', { f: F }, 'oi')).textos[0]).toContain('Recebi 2 fotos');
  });

  it('à mão: tipo, título, campos obrigatórios um por um, preço, descrição (PULAR = texto padrão) e resumo', () => {
    let r = resp(aposIdentificar({ f: F }, null, false));
    expect(r.estado).toBe('anunciar_tipo');
    r = resp(passoAnunciar(r.estado, r.contexto, '1'));
    expect(r.estado).toBe('anunciar_titulo');
    expect(resp(passoAnunciar(r.estado, r.contexto, 'abc')).textos[0]).toContain('de 5 a 120 letras');
    expect(resp(passoAnunciar(r.estado, r.contexto, 'me liga 61 99999 0000 ok')).textos[0]).toContain('não pode ter telefone');
    r = resp(passoAnunciar(r.estado, r.contexto, 'Moeda 960 Reis 1868'));
    expect([r.estado, r.textos.at(-1)]).toEqual(['anunciar_campo', expect.stringContaining('País?')]);
    r = resp(passoAnunciar(r.estado, r.contexto, 'Brasil'));
    expect(r.textos.at(-1)).toContain('Denominação?');
    r = resp(passoAnunciar(r.estado, r.contexto, 'PULAR'));
    expect(r.estado).toBe('anunciar_preco');
    expect(resp(passoAnunciar(r.estado, r.contexto, '0,10')).textos[0]).toContain('Não entendi o preço');
    r = resp(passoAnunciar(r.estado, r.contexto, '35,90'));
    expect(r.estado).toBe('anunciar_descricao');
    r = resp(passoAnunciar(r.estado, r.contexto, 'pular'));
    expect(r.estado).toBe('anunciar_confirmar');
    expect(r.contexto.d).toBe(DESCRICAO_PADRAO);
    expect(faltando(r.contexto)).toEqual(['denominacao']);
    expect(r.textos[0]).toContain('Falta: Denominação');
    expect(r.textos[0]).toContain('rascunho');
    const rep = resp(passoAnunciar(r.estado, r.contexto, 'réplica'));
    expect(rep.contexto.r).toBe(true);
    expect(rep.textos[0]).toContain('*Réplica:* sim');
    expect(passoAnunciar(r.estado, r.contexto, 'Publicar').acao).toBe('publicar');
    const corr = resp(passoAnunciar(r.estado, rep.contexto, 'corrigir'));
    expect([corr.estado, corr.contexto]).toEqual(['anunciar_tipo', { f: F, r: true }]);
  });

  it('com a sugestão da IA: preenche tipo, título e campos permitidos, pergunta só o que falta e marca a conferência (A55)', () => {
    const r = resp(aposIdentificar({ f: F }, { tipo: 'moeda', titulo: '960 Réis 1868 Império', campos: { pais: 'Brasil', periodo: 'Inventado', ano: 1868 } } as never, true));
    expect(r.contexto).toMatchObject({ t: 'moeda', ti: '960 Réis 1868 Império', c: { pais: 'Brasil', ano: 1868 }, g: 1 });
    expect(r.contexto.c).not.toHaveProperty('periodo');   // fora da lista de opções
    expect(r.estado).toBe('anunciar_campo');
    expect(r.textos.join('\n')).toContain('a IA sugeriu');
    expect(r.textos.at(-1)).toContain('Denominação?');
    const sem = resp(aposIdentificar({ f: F }, { tipo: 'moeda', titulo: 'x', campos: {} } as never, true));
    expect([sem.estado, sem.contexto.g, sem.textos[0]]).toEqual(['anunciar_tipo', 1, expect.stringContaining('não conseguiu identificar')]);
  });

  it('o corpo do anúncio passa no contrato do site (PUT /meus-anuncios/:id) e as fotos levam anverso, reverso e detalhe', () => {
    const x: CtxAnunciar = { f: [...F, '33333333-3333-4333-8333-333333333333'], t: 'moeda', ti: 'Moeda 960 Reis 1868', c: { pais: 'Brasil', denominacao: '960 Réis' }, p: null, d: DESCRICAO_PADRAO };
    const corpo = corpoAnuncio(x, 1, true);
    const rota = ROTAS_M1.find((r) => r.id === 'PUT /meus-anuncios/:id');
    expect(rota?.entrada.corpo?.safeParse(corpo).success).toBe(true);
    expect((corpo.fotos as Array<{ papel: string }>).map((f) => f.papel)).toEqual(['anverso', 'reverso', 'detalhe']);
    expect(corpo).toMatchObject({ declaracao_itens_proibidos: true, preco_centavos: null, replica: false });
    expect(textoResumo(x)).toContain('*Preço:* A combinar');
  });

  it('o contexto lido do banco é limpo e o contexto gravado cabe nos 2000 bytes da conversa', () => {
    const lido = lerCtx({ f: [...F, 'nao-e-uuid', ...Array(20).fill(F[0])], t: 'arma', ti: 5, c: { pais: 'Brasil', 'x-y': 'z', o: { a: 1 } }, p: 1.5, g: 2, r: 'sim' });
    expect(lido.f).toHaveLength(FOTOS_MAX);
    expect(lido).toEqual({ f: lido.f, c: { pais: 'Brasil' } });
    const cheio: CtxAnunciar = {
      f: Array.from({ length: FOTOS_MAX }, (_, i) => `${String(i).repeat(8)}-1111-4111-8111-111111111111`), t: 'moeda', ti: 'T'.repeat(120),
      c: { pais: 'P'.repeat(60), denominacao: 'D'.repeat(80), material: 'M'.repeat(60) }, ia: ['tipo', 'titulo', 'pais', 'denominacao', 'material'], g: 1, r: true, p: 123456
    };
    const r = resp(passoAnunciar('anunciar_descricao', cheio, 'á'.repeat(500)));
    expect(r.estado).toBe('anunciar_confirmar');
    expect(bytesBanco(r.contexto)).toBeLessThanOrEqual(2000);
    expect((r.contexto.d ?? '').length).toBeGreaterThanOrEqual(10);
  });
});
