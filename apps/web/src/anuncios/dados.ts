import { useEffect, useState } from 'react';
import type { z } from 'zod';
import type { DetalheAnuncioPublico, ListaAnuncios, PerfilPublico } from '@balcao/shared/contratos';
import type { ErroApi, Resposta } from '../api/cliente';
import { carregarApi } from '../conta/comum';

export type DetalheAnuncio = z.infer<typeof DetalheAnuncioPublico>;
export type PaginaAnuncios = z.infer<typeof ListaAnuncios>;
export type CartaoAnuncio = PaginaAnuncios['itens'][number];
export type Perfil = z.infer<typeof PerfilPublico>;

export type Carga<T> = { fase: 'carregando' } | { fase: 'ok'; dados: T } | { fase: 'erro'; erro: ErroApi };

/** Carrega uma rota GET pública. `chave` muda = nova carga; `buscar` null = não carrega (ainda). */
export function useCargaPublica<T>(chave: string | null, buscar: (api: typeof import('../api/cliente'), sinal: AbortSignal) => Promise<Resposta<T>>) {
  const [estado, setEstado] = useState<Carga<T>>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (chave === null) return;
    const ctl = new AbortController();
    setEstado({ fase: 'carregando' });
    carregarApi()
      .then((api) => buscar(api, ctl.signal))
      .then((r) => {
        if (r.ok) setEstado({ fase: 'ok', dados: r.dados });
        else if (r.erro.tipo !== 'cancelada') setEstado({ fase: 'erro', erro: r.erro });
      })
      .catch(() => setEstado({ fase: 'erro', erro: { tipo: 'rede', mensagem: 'Não deu para carregar.' } }));
    return () => ctl.abort();
  }, [chave, n]);
  return { estado, recarregar: () => setN((x) => x + 1) };
}

/** "2026-03-10" vira "10/03/2026" sem passar por fuso (é um dia, não um instante). */
export function diaBr(dia: string): string {
  return dia.split('-').reverse().join('/');
}

/** Esta resposta é "não existe ou não está disponível"? (404 uniforme, ou endereço fora do formato.) */
export function ehNaoEncontrado(e: ErroApi): boolean {
  return e.tipo === 'validacao' || (e.tipo === 'api' && (e.status === 404 || e.codigo === 'NAO_ENCONTRADO'));
}

/** Rótulos de reserva dos campos da peça, para o que o catálogo de tipos não descreve (detalhe e moderação). */
export const ROTULO_CAMPO: Record<string, string> = {
  pais: 'País',
  periodo: 'Período',
  denominacao: 'Denominação',
  ano: 'Ano',
  material: 'Material',
  conservacao: 'Conservação',
  peso: 'Peso',
  diametro: 'Diâmetro',
  espessura: 'Espessura',
  // nomes que o banco devolve (item.peso_g etc.): sem o catálogo de tipos, o rótulo não pode sair "Peso g"
  peso_g: 'Peso',
  diametro_mm: 'Diâmetro',
  espessura_mm: 'Espessura',
  largura: 'Largura',
  altura: 'Altura',
};
export const ROTULO_CONSERVACAO: Record<string, string> = {
  FDC: 'FDC, flor de cunho',
  SOB: 'SOB, soberba',
  MBC: 'MBC, muito bem conservada',
  BC: 'BC, bem conservada',
  R: 'R, regular',
};
