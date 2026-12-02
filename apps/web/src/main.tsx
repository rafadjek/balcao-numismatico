import './csp-sem-eval';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CONTRATO_VERSAO } from '@balcao/shared/contratos';
import './estilo.css';

const raiz = document.getElementById('raiz');
if (!raiz) throw new Error('Elemento #raiz ausente');

createRoot(raiz).render(
  <StrictMode>
    <main>
      <h1>Balcão — em construção</h1>
      <p>Versão do contrato: {CONTRATO_VERSAO}</p>
    </main>
  </StrictMode>,
);
