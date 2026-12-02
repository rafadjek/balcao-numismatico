import { useState } from 'react';
import { Campo } from '../ui/Campo';

interface PropsSenha {
  rotulo?: string;
  valor: string;
  aoMudar: (v: string) => void;
  /** "new-password" na criação e na troca; "current-password" no login e na reautenticação. */
  nova?: boolean;
  erro?: string;
  ajuda?: string;
  name?: string;
}

/** Senha com "Mostrar". Colar é liberado e não há teste cognitivo (WCAG 3.3.8). */
export function CampoSenha({ rotulo = 'Senha', valor, aoMudar, nova = false, erro, ajuda, name = 'senha' }: PropsSenha) {
  const [mostrar, setMostrar] = useState(false);
  return (
    <Campo
      rotulo={rotulo}
      name={name}
      type={mostrar ? 'text' : 'password'}
      autoComplete={nova ? 'new-password' : 'current-password'}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      value={valor}
      onChange={(e) => aoMudar(e.target.value)}
      erro={erro}
      ajuda={ajuda}
      acao={
        <button type="button" className="botao botao--secundario botao--compacto campo__mostrar" aria-label={mostrar ? 'Ocultar senha' : 'Mostrar senha'} onClick={() => setMostrar((m) => !m)}>
          {mostrar ? 'Ocultar' : 'Mostrar'}
        </button>
      }
    />
  );
}

interface PropsEmail {
  valor: string;
  aoMudar: (v: string) => void;
  erro?: string;
  rotulo?: string;
  ajuda?: string;
}

export function CampoEmail({ valor, aoMudar, erro, rotulo = 'E-mail', ajuda }: PropsEmail) {
  return (
    <Campo
      rotulo={rotulo}
      name="email"
      type="email"
      inputMode="email"
      autoComplete="email"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      value={valor}
      onChange={(e) => aoMudar(e.target.value)}
      erro={erro}
      ajuda={ajuda}
    />
  );
}
