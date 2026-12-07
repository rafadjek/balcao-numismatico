import { useEffect, useSyncExternalStore } from 'react';
import type { z } from 'zod';
import type { ListaAlbum } from '@balcao/shared/contratos';
import { itemDoAlbum } from '@balcao/shared/dominio';
import { carregarApi } from '../conta/comum';
import { useVisao } from './util';

export type Album = z.infer<typeof ListaAlbum>;

/**
 * Meu Álbum (0460) guardado em memória para todas as cartelas da tela: carrega uma vez por conta (GET /album) e é trocado
 * pela tela do álbum depois de incluir ou apagar. Visitante = álbum vazio, nenhum selo. Nada vai para o localStorage.
 */
let dono: string | null = null;
let textos: readonly string[] = [];
let pedido: Promise<void> | null = null;
const ouvintes = new Set<() => void>();
const avisar = () => ouvintes.forEach((f) => f());

export function guardarAlbum(conta: string, a: Album): void {
  dono = conta;
  textos = a.itens.map((i) => i.texto);
  avisar();
}

function carregar(conta: string): void {
  if (dono === conta || pedido) return;
  pedido = carregarApi()
    .then((api) => api.chamar<Album>('GET /album'))
    .then((r) => {
      if (r.ok) guardarAlbum(conta, r.dados);
    })
    .catch(() => undefined)
    .finally(() => {
      pedido = null;
    });
}

/** Os textos do álbum de quem está na conta (vazio para visitante). */
export function useTextosAlbum(): readonly string[] {
  const visao = useVisao();
  const conta = visao.fase === 'conta' ? visao.id : null;
  useEffect(() => {
    if (conta) carregar(conta);
  }, [conta]);
  const atuais = useSyncExternalStore(
    (f) => {
      ouvintes.add(f);
      return () => ouvintes.delete(f);
    },
    () => textos
  );
  return conta && dono === conta ? atuais : [];
}

/** O item do álbum que este título atende, ou null. */
export function useFaltaNoAlbum(titulo: string): string | null {
  const t = useTextosAlbum();
  return t.length ? itemDoAlbum(t, titulo) : null;
}
