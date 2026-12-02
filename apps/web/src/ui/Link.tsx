import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { navegar } from '../roteador';

/** Link interno: segue sendo <a href>, então Ctrl+clique, botão do meio e copiar endereço funcionam. */
export function Link({ href, onClick, ...resto }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  function aoClicar(e: MouseEvent<HTMLAnchorElement>) {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (resto.target && resto.target !== '_self') return;
    e.preventDefault();
    navegar(href);
  }
  return <a {...resto} href={href} onClick={aoClicar} />;
}
