import { useState, type FormEvent } from 'react';
import { Botao } from '../ui/Botao';
import { Link } from '../ui/Link';
import { CampoEmail } from './campos';
import { AvisoFalha, CartelaConta, EMAIL_OK, FolhaConta, minSeg, traduzirErro, useContagem, useEnvio, useFocoNoErro, type Falha } from './comum';

export default function Recuperar() {
  const [email, setEmail] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [enviado, setEnviado] = useState<string | null>(null);
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();
  const restante = useContagem(falha?.tipo === 'limite' ? falha.tentarEm : undefined);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    const n: Record<string, string> = {};
    if (!EMAIL_OK.test(email.trim())) n.email = 'Digite o e-mail da sua conta, como nome@exemplo.com.br.';
    setErros(n);
    setFalha(null);
    if (Object.keys(n).length) return focar();
    const r = await executar((api) => api.chamar('POST /auth/recuperar', { corpo: { email: email.trim() } }));
    if (!r) return;
    if (r.ok) return setEnviado(email.trim());
    const f = traduzirErro(r.erro);
    setFalha(f);
    setErros(f?.campos ?? {});
    focar();
  }

  if (enviado) {
    return (
      <FolhaConta>
        <CartelaConta icone="envelope" titulo="Veja o seu e-mail">
          <div role="status" className="texto-fluxo">
            <p>
              Recebemos o pedido para <strong className="quebra">{enviado}</strong>. Se houver uma conta com esse endereço, o e-mail chega em alguns minutos. Abra o link para continuar.
            </p>
          </div>
          <div className="acoes-linha">
            <Link href="/entrar" className="botao botao--secundario">
              Voltar para Entrar
            </Link>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }

  return (
    <FolhaConta>
      <CartelaConta icone="chave" titulo="Recuperar acesso">
        <form ref={ref} onSubmit={enviar} noValidate className="formulario">
          <p>Digite o e-mail da conta. Enviamos um link para você criar uma senha nova.</p>
          <AvisoFalha falha={falha} />
          <CampoEmail valor={email} aoMudar={setEmail} erro={erros.email} />
          <Botao type="submit" cheio carregando={enviando} motivoDesabilitado={restante > 0 ? `Dá para tentar de novo em ${minSeg(restante)}.` : undefined}>
            Enviar link
          </Botao>
        </form>
        <p className="links-linha">
          <Link href="/entrar">Voltar para Entrar</Link>
        </p>
      </CartelaConta>
    </FolhaConta>
  );
}
