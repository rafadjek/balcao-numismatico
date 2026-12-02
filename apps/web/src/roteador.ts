import { useSyncExternalStore } from 'react';

const EVENTO = 'balcao:navegou';

function assinar(aviso: () => void) {
  window.addEventListener('popstate', aviso);
  window.addEventListener(EVENTO, aviso);
  return () => {
    window.removeEventListener('popstate', aviso);
    window.removeEventListener(EVENTO, aviso);
  };
}

/** Caminho atual da URL, sem query. A URL é a fonte da verdade. */
export function useCaminho(): string {
  return useSyncExternalStore(
    assinar,
    () => window.location.pathname,
    () => '/',
  );
}

export function navegar(para: string) {
  window.history.pushState(null, '', para);
  window.dispatchEvent(new Event(EVENTO));
  window.scrollTo(0, 0);
}

/** Parte da URL depois do "?" (a busca e os filtros vivem aqui: a URL é a fonte da verdade). */
export function useConsulta(): string {
  return useSyncExternalStore(
    assinar,
    () => window.location.search,
    () => '',
  );
}
