import { useState } from 'react';
import { Botao } from '../ui/Botao';
import { Link } from '../ui/Link';
import { navegar } from '../roteador';
import { AvisoFalha, CartelaConta, FolhaConta, traduzirErro, useEnvio, type Falha } from './comum';
import { esquecerLink, guardarConfirmacao, linkDoEmail } from './fragmento';

const TOKEN_OK = /^[A-Za-z0-9_-]{16,256}$/;
const TIPOS = ['convite', 'recuperacao', 'troca_email'];

type Confirmacao =
  | { escopo: 'cadastro' | 'recuperacao'; expira_em: string; revisao: { nome: string | null; uf: string | null }; versoes_vigentes: { termos: string; privacidade: string } }
  | { escopo: 'troca_email'; confirmado: true };

/** O link do e-mail só abre esta tela. Quem envia é o botão: leitor automático de e-mail não gasta o link. */
export default function Confirmar() {
  const [link] = useState(linkDoEmail);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [emailTrocado, setEmailTrocado] = useState(false);
  const { enviando, executar } = useEnvio();
  const valido = link !== null && TOKEN_OK.test(link.tokenHash) && TIPOS.includes(link.tipo);

  async function confirmar() {
    if (!link || !valido) return;
    setFalha(null);
    // Contrato v2: a saída muda por escopo. Troca de e-mail é neutra (não abre sessão nem devolve e-mail).
    const r = await executar((api) => api.chamar<Confirmacao>('POST /auth/confirmar', { corpo: { token_hash: link.tokenHash, tipo: link.tipo } }));
    if (!r) return;
    if (!r.ok) return setFalha(traduzirErro(r.erro));
    esquecerLink();
    if (r.dados.escopo === 'troca_email') return setEmailTrocado(true);
    guardarConfirmacao({ escopo: r.dados.escopo, expiraEm: r.dados.expira_em, nome: r.dados.revisao.nome, uf: r.dados.revisao.uf, versoes: r.dados.versoes_vigentes });
    navegar(r.dados.escopo === 'cadastro' ? '/concluir' : '/nova-senha');
  }

  if (emailTrocado) {
    return (
      <FolhaConta>
        <CartelaConta icone="certo" titulo="E-mail confirmado">
          <p role="status">O novo e-mail ficou confirmado.</p>
          <div className="acoes-linha">
            <Link href="/conta" className="botao botao--primario">
              Ir para Conta
            </Link>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }

  if (!valido || (falha?.codigo === 'LINK_INVALIDO')) {
    return (
      <FolhaConta>
        <CartelaConta icone="alertaCirculo" titulo="Este link não vale mais">
          <p>O link está incompleto, já foi usado ou venceu. Peça um novo e abra direto do e-mail.</p>
          <div className="acoes-linha">
            <Link href="/recuperar" className="botao botao--primario">
              Pedir um link novo
            </Link>
            <Link href="/cadastro" className="botao botao--secundario">
              Criar conta
            </Link>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }

  return (
    <FolhaConta>
      <CartelaConta icone="envelope" titulo="Confirmar e continuar">
        <div className="formulario">
          <p>Toque no botão para confirmar o seu e-mail. O link só é usado depois deste toque.</p>
          <AvisoFalha falha={falha} />
          <Botao cheio carregando={enviando} textoCarregando="Confirmando…" onClick={confirmar}>
            Confirmar e continuar
          </Botao>
        </div>
      </CartelaConta>
    </FolhaConta>
  );
}
