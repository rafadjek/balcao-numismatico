import { useState, type FormEvent } from 'react';
import { UFS } from './ufs';
import { Botao } from '../ui/Botao';
import { Caixa } from '../ui/Caixa';
import { Campo } from '../ui/Campo';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { Selecao } from '../ui/Selecao';
import { CampoEmail } from './campos';
import { AvisoFalha, CartelaConta, EMAIL_OK, FolhaConta, ErroCarga, minSeg, useVersoes, traduzirErro, useContagem, useEnvio, useFocoNoErro, type Falha } from './comum';

const versaoBr = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('/') : v);

export default function Cadastrar() {
  const [email, setEmail] = useState('');
  const [nome, setNome] = useState('');
  const [uf, setUf] = useState('');
  const [aceite, setAceite] = useState(false);
  const [maior, setMaior] = useState(false);
  const [site, setSite] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [enviado, setEnviado] = useState<string | null>(null);
  const { estado: textos, recarregar } = useVersoes();
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();
  const restante = useContagem(falha?.tipo === 'limite' ? falha.tentarEm : undefined);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (textos.fase !== 'pronta') return;
    const versoes = textos.versoes;
    const n: Record<string, string> = {};
    if (!EMAIL_OK.test(email.trim())) n.email = 'Digite um e-mail válido, como nome@exemplo.com.br.';
    if (nome.trim().length < 2 || nome.trim().length > 60) n.nome = 'Use de 2 a 60 letras. É o nome que aparece nos seus anúncios.';
    if (!uf) n.uf = 'Escolha o seu estado.';
    if (!aceite) n.aceite = 'Para criar a conta, marque que leu e aceita os Termos e a Privacidade.';
    if (!maior) n.maioridade = 'Para criar a conta, confirme que você tem 18 anos ou mais.';
    setErros(n);
    setFalha(null);
    if (Object.keys(n).length) return focar();
    const r = await executar((api) =>
      api.chamar('POST /auth/cadastro', {
        corpo: {
          email: email.trim(),
          nome: nome.trim(),
          uf,
          aceites: { termos: versoes.termos, privacidade: versoes.privacidade },
          maioridade: true,
          ...(site ? { site } : {}),
        },
      }),
    );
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
              Recebemos o pedido para <strong className="quebra">{enviado}</strong>. Se o endereço puder ser usado, o e-mail chega em alguns minutos. Abra o link para continuar.
            </p>
            <p>Não chegou? Olhe a caixa de spam. Se continuar sem chegar, peça de novo.</p>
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
    <FolhaConta
      legenda={
        <>
          <p className="legenda-conta__item">
            <Icone nome="info" tamanho={20} />
            <span>Telefone e cidade não são pedidos agora. Você só informa depois, em Conta, se quiser.</span>
          </p>
          <p className="legenda-conta__item">
            <Icone nome="envelope" tamanho={20} />
            <span>Depois deste passo, enviamos um link por e-mail. É nele que você define a senha.</span>
          </p>
        </>
      }
    >
      <CartelaConta icone="mais" titulo="Criar conta">
        <form ref={ref} onSubmit={enviar} noValidate className="formulario">
          {textos.fase === 'erro' && <ErroCarga falha={textos.falha} aoTentar={recarregar} />}
          <AvisoFalha falha={falha} />
          <CampoEmail valor={email} aoMudar={setEmail} erro={erros.email} />
          <Campo
            rotulo="Nome de exibição"
            name="nome"
            autoComplete="nickname"
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            erro={erros.nome}
            ajuda="Aparece nos seus anúncios. Não coloque telefone nem e-mail."
          />
          <Selecao rotulo="Estado (UF)" name="uf" autoComplete="address-level1" value={uf} onChange={(e) => setUf(e.target.value)} erro={erros.uf}>
            <option value="">Escolha o estado</option>
            {UFS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </Selecao>
          <div className="campo-oculto" hidden>
            <label>
              Deixe em branco
              <input type="text" name="site" tabIndex={-1} autoComplete="off" value={site} onChange={(e) => setSite(e.target.value)} />
            </label>
          </div>
          <fieldset className="grupo-aceites">
            <legend className="so-leitor">Aceites</legend>
            <Caixa name="aceite" checked={aceite} onChange={(e) => setAceite(e.target.checked)} erro={erros.aceite ?? erros['aceites.termos'] ?? erros['aceites.privacidade']}>
              Li e aceito os <Link href="/termos" target="_blank" rel="noopener">Termos de uso</Link> e a <Link href="/politica-de-privacidade" target="_blank" rel="noopener">Política de privacidade</Link> {textos.fase === 'pronta' && ` (versões ${versaoBr(textos.versoes.termos)} e ${versaoBr(textos.versoes.privacidade)})`}.
            </Caixa>
            <Caixa name="maioridade" checked={maior} onChange={(e) => setMaior(e.target.checked)} erro={erros.maioridade}>
              Declaro que tenho 18 anos ou mais.
            </Caixa>
          </fieldset>
          <Botao
            type="submit"
            cheio
            carregando={enviando}
            motivoDesabilitado={restante > 0 ? `Dá para tentar de novo em ${minSeg(restante)}.` : textos.fase === 'carregando' ? 'Carregando os textos de Termos e Privacidade…' : textos.fase === 'erro' ? 'Não deu para carregar os textos. Use “Tentar de novo”.' : undefined}
          >
            Criar conta
          </Botao>
        </form>
        <p className="links-linha">
          <span>Já tem conta?</span>
          <Link href="/entrar">Entrar</Link>
        </p>
      </CartelaConta>
    </FolhaConta>
  );
}
