import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import type { ContaPropria } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { navegar } from '../roteador';
import { AvisoFalha, CartelaCarregando, CartelaConta, EMAIL_OK, ErroCarga, PedeEntrar, traduzirErro, useCarga, useEnvio, useFocoNoErro, type Falha } from './comum';
import { ModalReautenticar } from './Reautenticar';

type Dados = z.infer<typeof ContaPropria>;

/** Sair deste aparelho ou de todos. O contrato não lista as sessões abertas, então não há lista aqui. */
function Sessoes() {
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();

  async function sair(todas: boolean) {
    setFalha(null);
    const r = await executar((api) => api.chamar(todas ? 'POST /auth/logout-todas' : 'POST /auth/logout'));
    if (!r) return;
    if (r.ok) {
      (await import('../api/cliente')).definirCsrf(null);
      navegar('/entrar');
      return;
    }
    setFalha(traduzirErro(r.erro));
  }

  return (
    <>
      <p>A sessão vale 7 dias sem uso. Perdeu o celular ou entrou num aparelho emprestado? Saia de todos: você precisará entrar de novo em cada um.</p>
      <AvisoFalha falha={falha} />
      <div className="acoes-linha">
        <Botao variante="secundario" carregando={enviando} textoCarregando="Saindo…" onClick={() => sair(false)}>
          Sair deste aparelho
        </Botao>
        <Botao variante="perigo" carregando={enviando} textoCarregando="Saindo…" onClick={() => sair(true)}>
          Sair de todos os aparelhos
        </Botao>
      </div>
    </>
  );
}

/** Troca de senha: o contrato não tem rota direta; o caminho é o link enviado ao e-mail, depois de confirmar a senha atual. */
function TrocarSenha({ email }: { email: string }) {
  const [aberto, setAberto] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();

  async function enviar() {
    setAberto(false);
    setFalha(null);
    const r = await executar((api) => api.chamar('POST /auth/recuperar', { corpo: { email } }));
    if (!r) return;
    if (r.ok) return setEnviado(true);
    setFalha(traduzirErro(r.erro));
  }

  return (
    <>
      <p>
        Enviamos um link para <span className="quebra">{email}</span>. Ao trocar a senha por ele, você sai de todos os aparelhos.
      </p>
      <AvisoFalha falha={falha} contagem />
      {enviado && (
        <Aviso tom="sucesso" viva>
          Link enviado. Ele chega em alguns minutos; olhe também a caixa de spam.
        </Aviso>
      )}
      <div className="acoes-linha">
        <Botao variante="secundario" carregando={enviando} textoCarregando="Enviando…" onClick={() => setAberto(true)}>
          Enviar link para trocar a senha
        </Botao>
      </div>
      {aberto && (
        <ModalReautenticar
          titulo="Trocar a senha?"
          texto="Antes de enviar o link, confirme a sua senha atual."
          botao="Enviar o link"
          aoConcluir={enviar}
          aoFechar={() => setAberto(false)}
        />
      )}
    </>
  );
}

function TrocarEmail({ atual }: { atual: string }) {
  const [novo, setNovo] = useState('');
  const [erro, setErro] = useState('');
  const [aberto, setAberto] = useState(false);
  const [enviado, setEnviado] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();

  function pedir(e: FormEvent) {
    e.preventDefault();
    setEnviado('');
    setFalha(null);
    const v = novo.trim();
    if (!EMAIL_OK.test(v)) {
      setErro('Digite um e-mail completo, como nome@exemplo.com.br.');
      return focar();
    }
    if (v.toLowerCase() === atual.toLowerCase()) {
      setErro('Esse já é o e-mail da sua conta. Digite outro.');
      return focar();
    }
    setErro('');
    setAberto(true);
  }

  async function enviar(senha: string) {
    setAberto(false);
    const v = novo.trim();
    const r = await executar((api) => api.chamar('POST /conta/email', { corpo: { novo_email: v, senha } }));
    if (!r) return;
    if (r.ok) {
      setEnviado(v);
      return setNovo('');
    }
    const f = traduzirErro(r.erro);
    setFalha(f);
    if (r.erro.tipo === 'api' && r.erro.codigo === 'EMAIL_INDISPONIVEL') {
      setFalha(null);
      setErro('Não dá para usar este e-mail. Tente outro.');
      focar();
    }
  }

  return (
    <>
      <p>
        O e-mail atual é <span className="quebra">{atual}</span>. Ele continua valendo até você confirmar o novo pelo link que enviamos.
      </p>
      <form ref={ref} onSubmit={pedir} noValidate className="formulario">
        <AvisoFalha falha={falha} contagem />
        {enviado && (
          <Aviso tom="sucesso" viva>
            Se {enviado} puder ser usado, o link de confirmação já está a caminho.
          </Aviso>
        )}
        <Campo rotulo="Novo e-mail" name="novo_email" type="email" inputMode="email" autoComplete="email" value={novo} onChange={(e) => setNovo(e.target.value)} erro={erro} />
        <div className="acoes-linha">
          <Botao type="submit" variante="secundario" carregando={enviando} textoCarregando="Enviando…">
            Trocar o e-mail
          </Botao>
        </div>
      </form>
      {aberto && (
        <ModalReautenticar
          titulo="Trocar o e-mail?"
          texto={`Confirme a sua senha para enviar o link de confirmação para ${novo.trim()}.`}
          botao="Enviar o link"
          aoConcluir={enviar}
          aoFechar={() => setAberto(false)}
        />
      )}
    </>
  );
}

export default function Seguranca() {
  const { estado, recarregar } = useCarga<Dados>('GET /conta');
  if (estado.fase === 'carregando') return <CartelaCarregando texto="Carregando a segurança da conta…" />;
  if (estado.fase === 'visitante') return <PedeEntrar texto="As opções de segurança ficam na conta. Entre para continuar." />;
  if (estado.fase === 'erro') {
    return (
      <div className="pagina-conta">
        <h1>Segurança</h1>
        <ErroCarga falha={estado.falha} aoTentar={recarregar} />
      </div>
    );
  }
  const email = estado.dados.email;
  return (
    <div className="pagina-conta">
      <h1>Segurança</h1>
      <div className="grade-conta">
        <CartelaConta icone="saida" titulo="Sessões" nivel={2} id="sessoes">
          <Sessoes />
        </CartelaConta>
        <CartelaConta icone="cadeado" titulo="Senha" nivel={2} id="senha">
          <TrocarSenha email={email} />
        </CartelaConta>
        <CartelaConta icone="envelope" titulo="E-mail da conta" nivel={2} id="email">
          <TrocarEmail atual={email} />
        </CartelaConta>
      </div>
    </div>
  );
}
