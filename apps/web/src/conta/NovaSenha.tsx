import { useState, type FormEvent } from 'react';
import { Botao } from '../ui/Botao';
import { Link } from '../ui/Link';
import { CampoSenha } from './campos';
import { MSG_SENHA_CURTA, MSG_SENHA_LONGA, AvisoFalha, CartelaConta, FolhaConta, traduzirErro, useEnvio, useFocoNoErro, type Falha } from './comum';
import { confirmacaoFeita, guardarConfirmacao } from './fragmento';

export default function NovaSenha() {
  const [c] = useState(confirmacaoFeita);
  const [senha, setSenha] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [feito, setFeito] = useState(false);
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();

  if (feito) {
    return (
      <FolhaConta>
        <CartelaConta icone="certo" titulo="Senha trocada">
          <p role="status">Pronto. Por segurança, você saiu de todos os aparelhos. Entre com a senha nova.</p>
          <div className="acoes-linha">
            <Link href="/entrar" className="botao botao--primario">
              Entrar
            </Link>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }

  if (!c || c.escopo !== 'recuperacao') {
    return (
      <FolhaConta>
        <CartelaConta icone="alertaCirculo" titulo="Falta confirmar o link">
          <p>Abra o link do e-mail de novo e toque em “Confirmar e continuar”. Se ele não vale mais, peça outro.</p>
          <div className="acoes-linha">
            <Link href="/recuperar" className="botao botao--primario">
              Pedir um link novo
            </Link>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }

  async function enviar(e: FormEvent) {
    e.preventDefault();
    const n: Record<string, string> = {};
    if (senha.length < 12) n.senha = MSG_SENHA_CURTA;
    else if (senha.length > 128) n.senha = MSG_SENHA_LONGA;
    setErros(n);
    setFalha(null);
    if (Object.keys(n).length) return focar();
    const r = await executar((api) => api.chamar('POST /auth/nova-senha', { corpo: { senha } }));
    if (!r) return;
    if (r.ok) {
      guardarConfirmacao(null);
      return setFeito(true);
    }
    const f = traduzirErro(r.erro);
    setFalha(f);
    setErros(f?.campos ?? {});
    focar();
  }

  return (
    <FolhaConta>
      <CartelaConta icone="chave" titulo="Criar senha nova">
        <form ref={ref} onSubmit={enviar} noValidate className="formulario">
          <p>Escolha a senha nova. Ao salvar, saímos da conta em todos os aparelhos.</p>
          <AvisoFalha falha={falha} />
          <CampoSenha rotulo="Senha nova" nova valor={senha} aoMudar={setSenha} erro={erros.senha} ajuda="De 12 a 128 caracteres. Uma frase longa serve. Pode colar de um gerenciador de senhas." />
          <Botao type="submit" cheio carregando={enviando}>
            Salvar senha nova
          </Botao>
        </form>
      </CartelaConta>
    </FolhaConta>
  );
}
