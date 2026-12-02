import { useEffect, useRef, useState } from 'react';
import { AreaTexto } from '../ui/AreaTexto';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { AvisoFalha, traduzirErro, useEnvio, type Falha } from '../conta/comum';

const NOTAS: [number, string][] = [
  [1, 'Ruim'],
  [2, 'Fraca'],
  [3, 'Regular'],
  [4, 'Boa'],
  [5, 'Ótima'],
];

interface Props {
  negociacaoId: string;
  vendedor: string;
  aoEnviar: () => void;
  aoCancelar: () => void;
}

/** Avaliação do vendedor: nota de 1 a 5 por teclado (setas nos botões de escolha) e comentário de até 300 letras. */
export function Avaliar({ negociacaoId, vendedor, aoEnviar, aoCancelar }: Props) {
  const [nota, setNota] = useState(0);
  const [comentario, setComentario] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const chave = useRef(crypto.randomUUID());
  const painel = useRef<HTMLFormElement>(null);
  const { enviando, executar } = useEnvio();

  useEffect(() => {
    painel.current?.focus();
  }, []);

  async function enviar() {
    const e: Record<string, string> = {};
    if (nota === 0) e.nota = 'Escolha uma nota de 1 a 5.';
    if (comentario.length > 300) e.comentario = 'Use até 300 caracteres.';
    setErros(e);
    setFalha(null);
    if (Object.keys(e).length) {
      painel.current?.querySelector<HTMLElement>(e.nota ? 'input[type=radio]' : 'textarea')?.focus();
      return;
    }
    const corpo = { nota, ...(comentario.trim() ? { comentario: comentario.trim() } : {}) };
    const r = await executar((api) => api.chamar('POST /negociacoes/:id/avaliacao', { params: { id: negociacaoId }, corpo, idempotencyKey: chave.current }));
    if (!r) return;
    if (r.ok) return aoEnviar();
    if (r.erro.tipo === 'cancelada') return;
    if (r.erro.tipo === 'api' && r.erro.codigo === 'AVALIACAO_NAO_PERMITIDA') return setFalha({ tipo: 'geral', mensagem: 'Esta negociação ainda não permite avaliação. Só vale depois que as duas partes confirmam.', campos: {} });
    if (r.erro.tipo === 'api' && r.erro.codigo === 'CONFLITO') return setFalha({ tipo: 'geral', mensagem: 'Você já avaliou esta negociação. Cada parte avalia uma vez.', campos: {} });
    const f = traduzirErro(r.erro);
    if (f?.campos.comentario || f?.campos['corpo.comentario']) return setErros({ comentario: 'Tire telefone, e-mail e endereços de site do comentário. Eles não são permitidos.' });
    setFalha(f);
  }

  return (
    <form
      className="avaliar"
      aria-labelledby="avaliar-titulo"
      noValidate
      tabIndex={-1}
      ref={painel}
      onSubmit={(ev) => {
        ev.preventDefault();
        void enviar();
      }}
    >
      <h3 id="avaliar-titulo">Avaliar {vendedor}</h3>
      <fieldset className="avaliar__nota" aria-describedby={erros.nota ? 'avaliar-erro-nota' : undefined}>
        <legend>Sua nota para a negociação</legend>
        <div className="avaliar__opcoes">
          {NOTAS.map(([v, rotulo]) => (
            <label key={v} className="avaliar__opcao">
              <input
                type="radio"
                name="nota"
                value={v}
                checked={nota === v}
                onChange={() => {
                  setNota(v);
                  setErros((x) => ({ ...x, nota: '' }));
                }}
                aria-label={`${v} de 5: ${rotulo}`}
              />
              <span className="avaliar__numero" aria-hidden="true">
                {v}
              </span>
              <span className="avaliar__palavra" aria-hidden="true">
                {rotulo}
              </span>
            </label>
          ))}
        </div>
        <div aria-live="polite">
          {erros.nota && (
            <p className="campo__erro" id="avaliar-erro-nota">
              <Icone nome="alertaCirculo" tamanho={20} />
              <span>{erros.nota}</span>
            </p>
          )}
        </div>
      </fieldset>
      <div>
        <AreaTexto
          rotulo="Comentário"
          opcional
          rows={3}
          maxLength={300}
          value={comentario}
          onChange={(ev) => setComentario(ev.target.value)}
          erro={erros.comentario}
          ajuda="Fale da negociação, sem telefone nem e-mail. Pode ser denunciado e analisado pela moderação."
        />
        <p className="avaliar__contagem medida" aria-hidden="true">
          {comentario.length} de 300
        </p>
      </div>
      <AvisoFalha falha={falha} contagem />
      <div className="acoes-linha">
        <Botao type="submit" carregando={enviando} textoCarregando="Enviando…">
          Enviar avaliação
        </Botao>
        <button type="button" className="botao botao--secundario" onClick={aoCancelar}>
          Agora não
        </button>
      </div>
    </form>
  );
}
