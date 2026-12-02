import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './estilo.css';
import { App } from './App';
import { capturarFragmento } from './conta/fragmento';

// O fragmento do link do e-mail (#th=...) é lido e apagado da barra de endereço antes de qualquer tela.
capturarFragmento();

const raiz = document.getElementById('raiz');
if (!raiz) throw new Error('Elemento #raiz ausente');

createRoot(raiz).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
