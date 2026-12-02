import { useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { traduzirErro, useEnvio } from '../conta/comum';
import type { Visao } from './util';

interface Props {
  visao: Visao;
  anuncioId: string;
  codigo: string;
}

/** "Tenho interesse": uma vez por anúncio. O vendedor vê só o seu nome de exibição. */
export function Interesse({ visao, anuncioId, codigo }: Props) {
  const [registrado, setRegistrado] = useState(false);
  const [erro, setErro] = useState('');
  const { enviando, executar } = useEnvio();

  if (visao.fase === 'carregando') return null;
  if (visao.fase === 'visitante') {
    return (
      <Link href={`/entrar?voltar=${encodeURIComponent(`/anuncio/${codigo.slice(1)}`)}`} className="botao botao--secundario botao--cheio">
        Tenho interesse
      </Link>
    );
  }

  async function mudar(registrar: boolean) {
    setErro('');
    const r = await executar((api) => api.chamar(registrar ? 'PUT /anuncios/:id/interesse' : 'DELETE /anuncios/:id/interesse', { params: { id: anuncioId } }));
    if (!r) return;
    if (r.ok) return setRegistrado(registrar);
    if (r.erro.tipo === 'cancelada') return;
    if (r.erro.tipo === 'api' && r.erro.codigo === 'BLOQUEADO') return setErro('Não foi possível registrar interesse neste anúncio.');
    const f = traduzirErro(r.erro);
    setErro(f?.tipo === 'limite' ? 'Muitas ações seguidas. Espere um pouco e tente de novo.' : (f?.mensagem ?? 'Não deu para registrar agora. Tente de novo.'));
  }

  return (
    <div className="interesse">
      {registrado ? (
        <div className="interesse__feito" role="status">
          <Icone nome="certo" tamanho={22} />
          <p>
            <strong>Interesse registrado.</strong> O vendedor vê o seu nome de exibição na lista de interessados.
          </p>
          <button type="button" className="botao-texto" aria-disabled={enviando || undefined} onClick={() => !enviando && void mudar(false)}>
            Retirar interesse
          </button>
        </div>
      ) : (
        <>
          <button type="button" className="botao botao--secundario botao--cheio" aria-disabled={enviando || undefined} aria-busy={enviando || undefined} onClick={() => !enviando && void mudar(true)}>
            {enviando ? 'Registrando…' : 'Tenho interesse'}
          </button>
          <p className="acoes__ajuda">O vendedor vê só o seu nome de exibição.</p>
        </>
      )}
      {erro && (
        <Aviso tom="erro" viva>
          {erro}
        </Aviso>
      )}
    </div>
  );
}
