import { useEffect, useState } from 'react';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { carregarApi, traduzirErro, useEnvio } from '../conta/comum';
import type { Visao } from './util';

interface Props {
  visao: Visao;
  anuncioId: string;
  codigo: string;
  titulo: string;
}

/** Coração do detalhe: privado, sem contador. O estado vem da própria lista de favoritos (o contrato não tem "este anúncio está nos favoritos?"). */
export function Favoritar({ visao, anuncioId, codigo, titulo }: Props) {
  const [guardado, setGuardado] = useState(false);
  const [aviso, setAviso] = useState('');
  const [erro, setErro] = useState('');
  const { enviando, executar } = useEnvio();
  const logado = visao.fase === 'conta';

  useEffect(() => {
    if (!logado) return;
    const ctl = new AbortController();
    (async () => {
      const api = await carregarApi();
      let cursor: string | undefined;
      for (let pagina = 0; pagina < 4; pagina++) {
        const r = await api.chamar<{ itens: { codigo: string }[]; proximo_cursor: string | null }>('GET /favoritos', { query: { limite: 50, ...(cursor ? { cursor } : {}) }, sinal: ctl.signal });
        if (!r.ok) return;
        if (r.dados.itens.some((i) => i.codigo === codigo)) return setGuardado(true);
        if (!r.dados.proximo_cursor) return;
        cursor = r.dados.proximo_cursor;
      }
    })().catch(() => undefined);
    return () => ctl.abort();
  }, [logado, codigo]);

  if (visao.fase === 'carregando') return <span className="botao-icone botao-icone--espera" aria-hidden="true" />;
  if (visao.fase === 'visitante') {
    return (
      <Link href={`/entrar?voltar=${encodeURIComponent(`/anuncio/${codigo.slice(1)}`)}`} className="botao-icone" aria-label="Entrar para guardar nos favoritos">
        <Icone nome="coracao" />
      </Link>
    );
  }

  async function alternar() {
    setErro('');
    const querGuardar = !guardado;
    const r = await executar((api) => api.chamar(querGuardar ? 'PUT /favoritos/:id' : 'DELETE /favoritos/:id', { params: { id: anuncioId } }));
    if (!r) return;
    if (r.ok) {
      setGuardado(querGuardar);
      setAviso(querGuardar ? 'Guardado nos favoritos. Só você vê esta lista.' : 'Removido dos favoritos.');
      return;
    }
    if (r.erro.tipo === 'cancelada') return;
    const f = traduzirErro(r.erro);
    setErro(f?.tipo === 'limite' ? 'Muitas ações seguidas. Espere um pouco e tente de novo.' : (f?.mensagem ?? 'Não deu para guardar agora.'));
  }

  return (
    <div className="favoritar">
      <button
        type="button"
        className="botao-icone"
        aria-pressed={guardado}
        aria-disabled={enviando || undefined}
        aria-label={guardado ? `Remover dos favoritos: ${titulo}` : `Guardar nos favoritos: ${titulo}`}
        onClick={() => !enviando && void alternar()}
      >
        <Icone nome="coracao" />
      </button>
      <p className="so-leitor" role="status">
        {aviso}
      </p>
      {erro && (
        <p className="favoritar__erro" role="alert">
          {erro}
        </p>
      )}
    </div>
  );
}
