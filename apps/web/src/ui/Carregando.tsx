import { useEffect, useState } from 'react';

export function CartelaEsqueleto() {
  return (
    <li className="esqueleto" aria-hidden="true">
      <div className="esqueleto__foto">
        <div className="esqueleto__janela" />
      </div>
      <div className="esqueleto__corpo">
        <div className="esqueleto__linha" />
        <div className="esqueleto__linha esqueleto__linha--curta" />
      </div>
    </li>
  );
}

/** Esqueleto de lista: sem círculo girando; depois de 8 s o texto muda. */
export function ListaCarregando({ quantidade = 4 }: { quantidade?: number }) {
  const [demorou, setDemorou] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setDemorou(true), 8000);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div>
      <p className="carregando__texto" role="status">
        {demorou ? 'Está demorando mais que o normal. Continuamos tentando.' : 'Buscando peças…'}
      </p>
      <ul className="grade-cartelas">
        {Array.from({ length: quantidade }, (_, i) => (
          <CartelaEsqueleto key={i} />
        ))}
      </ul>
    </div>
  );
}
