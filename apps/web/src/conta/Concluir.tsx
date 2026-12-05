import { useState, type FormEvent } from 'react';
import { UFS } from './ufs';
import { Botao } from '../ui/Botao';
import { Caixa } from '../ui/Caixa';
import { Campo } from '../ui/Campo';
import { Link } from '../ui/Link';
import { Selecao } from '../ui/Selecao';
import { navegar } from '../roteador';
import { CampoSenha } from './campos';
import { MSG_SENHA_CURTA, MSG_SENHA_LONGA, AvisoFalha, CartelaConta, FolhaConta, traduzirErro, useEnvio, useFocoNoErro, type Falha } from './comum';
import { confirmacaoFeita, guardarConfirmacao } from './fragmento';

export default function Concluir() {
  const [c] = useState(confirmacaoFeita);
  const [nome, setNome] = useState(c?.nome ?? '');
  const [uf, setUf] = useState(c?.uf ?? '');
  const [senha, setSenha] = useState('');
  const [aceite, setAceite] = useState(false);
  const [maior, setMaior] = useState(false);
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();

  if (!c || c.escopo !== 'cadastro') {
    return (
      <FolhaConta>
        <CartelaConta icone="alertaCirculo" titulo="Falta confirmar o link">
          <p>Abra o link do e-mail de novo e toque em “Confirmar e continuar”. Se ele não vale mais, crie a conta outra vez.</p>
          <div className="acoes-linha">
            <Link href="/cadastro" className="botao botao--primario">
              Criar conta
            </Link>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (!c) return;
    const n: Record<string, string> = {};
    if (nome.trim().length < 2 || nome.trim().length > 60) n.nome = 'Use de 2 a 60 letras. É o nome que aparece nos seus anúncios.';
    if (!uf) n.uf = 'Escolha o seu estado.';
    if (senha.length < 12) n.senha = MSG_SENHA_CURTA;
    else if (senha.length > 128) n.senha = MSG_SENHA_LONGA;
    if (!aceite) n.aceite = 'Para concluir, marque que leu e aceita os Termos e a Privacidade.';
    if (!maior) n.maioridade = 'Para concluir, confirme que você tem 18 anos ou mais.';
    setErros(n);
    setFalha(null);
    if (Object.keys(n).length) return focar();
    // A conclusão cria a conta, mas a sessão continua restrita ao cadastro: a tela entra com a senha recém-criada.
    let entrou = false;
    const r = await executar(async (api) => {
      const fim = await api.chamar<{ conta: { email: string } }>('POST /auth/concluir', { corpo: { nome: nome.trim(), uf, senha, aceites: c.versoes, maioridade: true } });
      if (fim.ok) entrou = (await api.chamar('POST /auth/login', { corpo: { email: fim.dados.conta.email, senha } })).ok;
      return fim;
    });
    if (!r) return;
    if (r.ok) {
      guardarConfirmacao(null);
      navegar(entrou ? '/conta' : '/entrar?conta=criada');
      return;
    }
    const f = traduzirErro(r.erro);
    setFalha(f);
    setErros(f?.campos ?? {});
    focar();
  }

  if (falha?.codigo === 'CADASTRO_EXPIRADO') {
    return (
      <FolhaConta>
        <CartelaConta icone="relogio" titulo="O cadastro venceu">
          <p>O prazo para concluir acabou. Comece de novo; leva um minuto.</p>
          <div className="acoes-linha">
            <Link href="/cadastro" className="botao botao--primario">
              Criar conta
            </Link>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }

  const versao = (v: string) => v.split('-').reverse().join('/');
  return (
    <FolhaConta>
      <CartelaConta icone="chave" titulo="Concluir o cadastro">
        <form ref={ref} onSubmit={enviar} noValidate className="formulario">
          <p>Confira nome e estado e crie a sua senha. Seu e-mail já está confirmado.</p>
          <AvisoFalha falha={falha} />
          <Campo rotulo="Nome de exibição" name="nome" autoComplete="nickname" value={nome} onChange={(e) => setNome(e.target.value)} erro={erros.nome} ajuda="Aparece nos seus anúncios. Não coloque telefone nem e-mail." />
          <Selecao rotulo="Estado (UF)" name="uf" autoComplete="address-level1" value={uf} onChange={(e) => setUf(e.target.value)} erro={erros.uf}>
            <option value="">Escolha o estado</option>
            {UFS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </Selecao>
          <CampoSenha rotulo="Senha nova" nova valor={senha} aoMudar={setSenha} erro={erros.senha} ajuda="De 12 a 128 caracteres. Uma frase longa serve. Pode colar de um gerenciador de senhas." />
          <fieldset className="grupo-aceites">
            <legend className="so-leitor">Aceites</legend>
            <Caixa name="aceite" checked={aceite} onChange={(e) => setAceite(e.target.checked)} erro={erros.aceite ?? erros['aceites.termos'] ?? erros['aceites.privacidade']}>
              Li e aceito os <Link href="/termos" target="_blank" rel="noopener">Termos de uso</Link> (versão {versao(c.versoes.termos)}) e a <Link href="/politica-de-privacidade" target="_blank" rel="noopener">Política de privacidade</Link> (versão {versao(c.versoes.privacidade)}).
            </Caixa>
            <Caixa name="maioridade" checked={maior} onChange={(e) => setMaior(e.target.checked)} erro={erros.maioridade}>
              Declaro que tenho 18 anos ou mais.
            </Caixa>
          </fieldset>
          <Botao type="submit" cheio carregando={enviando}>
            Criar minha conta
          </Botao>
        </form>
      </CartelaConta>
    </FolhaConta>
  );
}
