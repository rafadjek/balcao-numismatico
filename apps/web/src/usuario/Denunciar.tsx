import { useEffect, useRef, useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { AreaTexto } from '../ui/AreaTexto';
import { Selecao } from '../ui/Selecao';
import { Link } from '../ui/Link';
import { AvisoFalha, traduzirErro, useEnvio, useSessao, type Falha } from '../conta/comum';
import { MOTIVOS } from '../moderacao/regras';

interface Props {
  alvoTipo: 'anuncio' | 'conta';
  alvoId: string;
  /** Para o nome acessível: "Denunciar este anúncio". */
  rotulo: string;
  /** Endereço de volta depois de entrar. */
  voltar: string;
  /** Não mostra o botão (por exemplo, no próprio perfil). */
  esconder?: boolean;
  className?: string;
}

/** Denúncia de anúncio ou de perfil: motivo da lista e texto curto. Só para quem entrou; o denunciante não aparece para o denunciado. */
export function Denunciar({ alvoTipo, alvoId, rotulo, voltar, esconder, className }: Props) {
  const { estado } = useSessao();
  const [aberto, setAberto] = useState(false);
  const [enviada, setEnviada] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [texto, setTexto] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [duplicada, setDuplicada] = useState(false);
  const chave = useRef(crypto.randomUUID());
  const painel = useRef<HTMLElement>(null);
  const resultado = useRef<HTMLDivElement>(null);
  const { enviando, executar } = useEnvio();

  useEffect(() => {
    if (aberto) painel.current?.querySelector<HTMLElement>('select')?.focus();
  }, [aberto]);
  // o formulário some depois do envio: o foco fica no aviso (sem isso cairia no corpo da página)
  useEffect(() => {
    if (enviada || duplicada) resultado.current?.focus();
  }, [enviada, duplicada]);

  const proprio = estado.fase === 'pronta' && !estado.sessao.visitante && alvoTipo === 'conta' && estado.sessao.conta.id === alvoId;
  if (esconder || proprio) return null;
  const visitante = estado.fase !== 'pronta' || estado.sessao.visitante;
  if (visitante) {
    return (
      <Link href={`/entrar?voltar=${encodeURIComponent(voltar)}`} className={`botao botao--secundario ${className ?? ''}`}>
        Denunciar
      </Link>
    );
  }
  if (enviada || duplicada) {
    return (
      <div ref={resultado} tabIndex={-1}>
        <Aviso tom={duplicada ? 'info' : 'sucesso'} viva>
          {duplicada ? 'Você já denunciou isto. A moderação vai analisar o caso.' : 'Denúncia enviada. A moderação vai analisar. Quem denunciou não aparece para a outra parte.'}
        </Aviso>
      </div>
    );
  }
  if (!aberto) {
    return (
      <button type="button" className={`botao botao--secundario ${className ?? ''}`} aria-label={rotulo} onClick={() => setAberto(true)}>
        Denunciar
      </button>
    );
  }

  async function enviar() {
    const e: Record<string, string> = {};
    if (!motivo) e.motivo = 'Escolha o motivo da denúncia.';
    setErros(e);
    if (Object.keys(e).length) return;
    setFalha(null);
    const corpo = { alvo_tipo: alvoTipo, alvo_id: alvoId, motivo, ...(texto.trim() ? { texto: texto.trim() } : {}) };
    const r = await executar((api) => api.chamar('POST /denuncias', { corpo, idempotencyKey: chave.current }));
    if (!r) return;
    if (r.ok) return setEnviada(true);
    if (r.erro.tipo === 'cancelada') return;
    if (r.erro.tipo === 'api' && r.erro.codigo === 'DENUNCIA_DUPLICADA') return setDuplicada(true);
    if (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_ENCONTRADO') return setFalha({ tipo: 'geral', mensagem: 'Isto não está mais disponível, então não dá para denunciar.', campos: {} });
    setFalha(traduzirErro(r.erro));
  }

  return (
    <section className="denuncia" aria-labelledby="denuncia-titulo" ref={painel}>
      <h2 id="denuncia-titulo">{rotulo}</h2>
      <form
        className="denuncia__form"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          void enviar();
        }}
      >
        <Selecao rotulo="Motivo" value={motivo} onChange={(ev) => {
            setMotivo(ev.target.value);
            setErros({});
          }} erro={erros.motivo}>
          <option value="">Escolha o motivo</option>
          {MOTIVOS.map(([v, r]) => (
            <option key={v} value={v}>
              {r}
            </option>
          ))}
        </Selecao>
        <AreaTexto rotulo="O que aconteceu" opcional rows={3} maxLength={500} value={texto} onChange={(ev) => setTexto(ev.target.value)} ajuda="Em poucas palavras. Não escreva telefone nem e-mail." />
        <AvisoFalha falha={falha} contagem textoLimite="Muitas denúncias em pouco tempo. Por segurança, pedimos uma pausa antes da próxima." />
        <div className="acoes-linha">
          <Botao type="submit" carregando={enviando} textoCarregando="Enviando…">
            Enviar denúncia
          </Botao>
          <button type="button" className="botao-texto" onClick={() => setAberto(false)}>
            Cancelar
          </button>
        </div>
      </form>
    </section>
  );
}
