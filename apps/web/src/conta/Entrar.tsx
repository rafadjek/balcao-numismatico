import { useState, type FormEvent } from 'react';
import { Botao } from '../ui/Botao';
import { Aviso } from '../ui/Faixas';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { navegar } from '../roteador';
import { CampoEmail, CampoSenha } from './campos';
import { MSG_SENHA_VAZIA, AvisoFalha, CartelaConta, EMAIL_OK, FolhaConta, destinoSeguro, minSeg, useContagem, useEnvio, useFocoNoErro, traduzirErro, type Falha } from './comum';

export default function Entrar() {
  const [email, setEmail] = useState('');
  // vindo do cadastro concluído quando a entrada automática não deu certo
  const [criada] = useState(() => new URLSearchParams(window.location.search).get('conta') === 'criada');
  const [senha, setSenha] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();
  const restante = useContagem(falha?.tipo === 'limite' ? falha.tentarEm : undefined);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    const novos: Record<string, string> = {};
    if (!EMAIL_OK.test(email.trim())) novos.email = 'Digite o e-mail da sua conta, como nome@exemplo.com.br.';
    if (!senha) novos.senha = MSG_SENHA_VAZIA;
    setErros(novos);
    setFalha(null);
    if (Object.keys(novos).length) return focar();
    const r = await executar((api) => api.chamar('POST /auth/login', { corpo: { email: email.trim(), senha } }));
    if (!r) return;
    if (r.ok) {
      navegar(destinoSeguro(new URLSearchParams(window.location.search).get('voltar'), '/conta'));
      return;
    }
    const f = traduzirErro(r.erro);
    setFalha(f);
    setErros(f?.campos ?? {});
    focar();
  }

  return (
    <FolhaConta
      legenda={
        <>
          <p className="legenda-conta__item">
            <Icone nome="info" tamanho={20} />
            <span>O Balcão não recebe pagamento nem garante a negociação.</span>
          </p>
          <p className="legenda-conta__item">
            <Icone nome="chave" tamanho={20} />
            <span>Pode colar a senha de um gerenciador. Não há teste de “não sou robô” aqui.</span>
          </p>
        </>
      }
    >
      <CartelaConta icone="usuario" titulo="Entrar">
        <form ref={ref} onSubmit={enviar} noValidate className="formulario">
          {criada && !falha && (
            <Aviso tom="sucesso" viva>
              Conta criada. Entre com o seu e-mail e a senha que acabou de criar.
            </Aviso>
          )}
          <AvisoFalha falha={falha} />
          <CampoEmail valor={email} aoMudar={setEmail} erro={erros.email} />
          <CampoSenha valor={senha} aoMudar={setSenha} erro={erros.senha} />
          <Botao
            type="submit"
            cheio
            carregando={enviando}
            motivoDesabilitado={restante > 0 ? `Dá para tentar de novo em ${minSeg(restante)}.` : undefined}
          >
            Entrar
          </Botao>
        </form>
        <p className="links-linha">
          <Link href="/recuperar">Esqueci a senha</Link>
          <Link href="/cadastro">Criar conta</Link>
        </p>
      </CartelaConta>
    </FolhaConta>
  );
}
