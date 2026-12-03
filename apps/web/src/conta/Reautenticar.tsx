import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Botao } from '../ui/Botao';
import { navegar } from '../roteador';
import { CampoSenha } from './campos';
import { AvisoFalha, CartelaConta, FolhaConta, destinoSeguro, minSeg, traduzirErro, useContagem, useEnvio, useFocoNoErro, type Falha } from './comum';

interface PropsForm {
  texto: ReactNode;
  botao: string;
  perigo?: boolean;
  /** Recebe a senha só para a ação seguinte que a exige (troca de e-mail); quem não precisa ignora. */
  aoConcluir: (senha: string) => void;
  aoVoltar?: () => void;
}

/** Pede a senha de novo (vale 10 min). O CSRF novo vai para a memória; nada vai para o armazenamento do navegador. */
export function FormReautenticar({ texto, botao, perigo = false, aoConcluir, aoVoltar }: PropsForm) {
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();
  const restante = useContagem(falha?.tipo === 'limite' ? falha.tentarEm : undefined);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setFalha(null);
    if (!senha) {
      setErro('Digite a sua senha para continuar.');
      return focar();
    }
    setErro('');
    const r = await executar((api) => api.chamar<{ reautenticado_ate: string; csrf: string }>('POST /auth/reautenticar', { corpo: { senha } }));
    if (!r) return;
    if (r.ok) {
      (await import('../api/cliente')).definirCsrf(r.dados.csrf);
      const usada = senha;
      setSenha('');
      return aoConcluir(usada);
    }
    const f = traduzirErro(r.erro);
    if (f?.tipo === 'credencial') {
      setErro('Senha incorreta. Confira e tente de novo.');
      setFalha(null);
    } else setFalha(f);
    focar();
  }

  return (
    <form ref={ref} onSubmit={enviar} noValidate className="formulario">
      <p>{texto}</p>
      <AvisoFalha falha={falha} />
      {falha?.tipo !== 'reauth' && (
        <>
          <CampoSenha valor={senha} aoMudar={setSenha} erro={erro} />
          <div className="acoes-linha acoes-linha--fim">
            {aoVoltar && (
              <Botao variante="secundario" onClick={aoVoltar}>
                Voltar
              </Botao>
            )}
            <Botao type="submit" variante={perigo ? 'perigo' : 'primario'} carregando={enviando} textoCarregando="Confirmando…" motivoDesabilitado={restante > 0 ? `Dá para tentar de novo em ${minSeg(restante)}.` : undefined}>
              {botao}
            </Botao>
          </div>
        </>
      )}
    </form>
  );
}

interface PropsModal extends Omit<PropsForm, 'aoVoltar'> {
  titulo: string;
  aoFechar: () => void;
}

/** Janela de diálogo nativa: o foco fica preso nela, Esc fecha e o foco volta para quem abriu. */
export function ModalReautenticar({ titulo, aoFechar, ...resto }: PropsModal) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} className="modal" aria-labelledby="modal-titulo" onClose={aoFechar}>
      <h2 id="modal-titulo">{titulo}</h2>
      <FormReautenticar {...resto} aoVoltar={aoFechar} />
    </dialog>
  );
}

export default function ReautenticarPagina() {
  const [feito, setFeito] = useState(false);
  const destino = destinoSeguro(new URLSearchParams(window.location.search).get('voltar'), '/conta');
  useEffect(() => {
    if (feito) navegar(destino);
  }, [feito, destino]);
  return (
    <FolhaConta>
      <CartelaConta icone="cadeado" titulo="Confirme a sua senha">
        <FormReautenticar texto="Para esta ação, precisamos confirmar que é você. A confirmação vale por 10 minutos." botao="Confirmar" aoConcluir={() => setFeito(true)} />
      </CartelaConta>
    </FolhaConta>
  );
}
