import { useState, type FormEvent } from 'react';
import { UFS } from './ufs';
import type { z } from 'zod';
import type { ContaPropria } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { Link } from '../ui/Link';
import { Selecao } from '../ui/Selecao';
import { navegar } from '../roteador';
import { ContatoVenda } from './ContatoVenda';
import { WhatsappConta } from './WhatsappConta';
import { FacebookConta } from './FacebookConta';
import { AvisoFalha, CartelaCarregando, CartelaConta, ErroCarga, FaixaSuspensa, PedeEntrar, dataBr, traduzirErro, useCarga, useEnvio, useFocoNoErro, type Falha } from './comum';

type Dados = z.infer<typeof ContaPropria>;
const ESTADOS: Record<Dados['estado'], string> = { ativa: 'Ativa', suspensa: 'Suspensa', banida: 'Banida', em_exclusao: 'Em exclusão' };

function Dado({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <div className="dado">
      <dt>{rotulo}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function EditarDados({ conta, aoSalvar, aoCancelar }: { conta: Dados; aoSalvar: (c: Dados) => void; aoCancelar: () => void }) {
  const [nome, setNome] = useState(conta.nome);
  const [uf, setUf] = useState<string>(conta.uf);
  const [cidade, setCidade] = useState(conta.cidade ?? '');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();

  async function enviar(e: FormEvent) {
    e.preventDefault();
    const n: Record<string, string> = {};
    if (nome.trim().length < 2 || nome.trim().length > 60) n.nome = 'Use de 2 a 60 letras. É o nome que aparece nos seus anúncios.';
    if (cidade.trim() && (cidade.trim().length < 2 || cidade.trim().length > 80)) n.cidade = 'Use de 2 a 80 letras, ou deixe em branco.';
    setErros(n);
    setFalha(null);
    if (Object.keys(n).length) return focar();
    const r = await executar((api) => api.chamar<Dados>('PATCH /conta', { corpo: { nome: nome.trim(), uf, cidade: cidade.trim() || null } }));
    if (!r) return;
    if (r.ok) return aoSalvar(r.dados);
    const f = traduzirErro(r.erro);
    setFalha(f);
    setErros(f?.campos ?? {});
    focar();
  }

  return (
    <form ref={ref} onSubmit={enviar} noValidate className="formulario">
      <AvisoFalha falha={falha} />
      <Campo rotulo="Nome de exibição" name="nome" autoComplete="nickname" value={nome} onChange={(e) => setNome(e.target.value)} erro={erros.nome} />
      <Selecao rotulo="Estado (UF)" name="uf" autoComplete="address-level1" value={uf} onChange={(e) => setUf(e.target.value)} erro={erros.uf}>
        {UFS.map((u) => (
          <option key={u} value={u}>
            {u}
          </option>
        ))}
      </Selecao>
      <Campo rotulo="Cidade" opcional name="cidade" autoComplete="address-level2" value={cidade} onChange={(e) => setCidade(e.target.value)} erro={erros.cidade} />
      <div className="acoes-linha">
        <Botao type="submit" carregando={enviando} textoCarregando="Salvando…">
          Salvar dados
        </Botao>
        <Botao variante="secundario" onClick={aoCancelar}>
          Cancelar
        </Botao>
      </div>
    </form>
  );
}

function Sessao() {
  const [falha, setFalha] = useState<Falha | null>(null);
  const [aviso, setAviso] = useState('');
  const { enviando, executar } = useEnvio();

  async function sair(todas: boolean) {
    setFalha(null);
    const r = await executar((api) => api.chamar(todas ? 'POST /auth/logout-todas' : 'POST /auth/logout'));
    if (!r) return;
    if (r.ok) {
      (await import('../api/cliente')).definirCsrf(null);
      setAviso(todas ? 'Você saiu de todos os aparelhos.' : 'Você saiu deste aparelho.');
      navegar('/entrar');
      return;
    }
    setFalha(traduzirErro(r.erro));
  }

  return (
    <>
      <p>Você está com a sessão aberta neste aparelho. Ela vale 7 dias sem uso.</p>
      <AvisoFalha falha={falha} />
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      <div className="acoes-linha">
        <Botao variante="secundario" carregando={enviando} textoCarregando="Saindo…" onClick={() => sair(false)}>
          Sair deste aparelho
        </Botao>
        <Botao variante="secundario" carregando={enviando} textoCarregando="Saindo…" onClick={() => sair(true)}>
          Sair de todos
        </Botao>
      </div>
      <div className="acoes-linha">
        <Link href="/conta/seguranca" className="botao-texto">
          Segurança: trocar senha ou e-mail
        </Link>
      </div>
    </>
  );
}

export default function Conta() {
  const { estado, recarregar, definir } = useCarga<Dados>('GET /conta');
  const [editando, setEditando] = useState(false);
  const [salvo, setSalvo] = useState(false);

  if (estado.fase === 'carregando') return <CartelaCarregando texto="Carregando a sua conta…" />;
  if (estado.fase === 'visitante') return <PedeEntrar texto="Sua conta fica guardada depois que você entra. Entre ou crie uma conta." />;
  if (estado.fase === 'erro') {
    return (
      <div className="pagina-conta">
        <h1>Conta</h1>
        <ErroCarga falha={estado.falha} aoTentar={recarregar} />
      </div>
    );
  }
  const c = estado.dados;
  return (
    <div className="pagina-conta">
      <h1>Sua conta</h1>
      {c.suspensao && <FaixaSuspensa motivo={c.suspensao.motivo} fim={c.suspensao.fim} />}
      {salvo && (
        <Aviso tom="sucesso" viva>
          Dados salvos.
        </Aviso>
      )}
      <div className="grade-conta">
        <CartelaConta icone="usuario" titulo="Seus dados" nivel={2} id="dados">
          {editando ? (
            <EditarDados
              conta={c}
              aoSalvar={(n) => {
                definir(n);
                setEditando(false);
                setSalvo(true);
              }}
              aoCancelar={() => setEditando(false)}
            />
          ) : (
            <>
              <dl className="dados">
                <Dado rotulo="Nome de exibição">{c.nome}</Dado>
                <Dado rotulo="Estado">{c.uf}</Dado>
                <Dado rotulo="Cidade">{c.cidade ?? 'Não informada'}</Dado>
              </dl>
              <div className="acoes-linha">
                <Botao
                  variante="secundario"
                  onClick={() => {
                    setSalvo(false);
                    setEditando(true);
                  }}
                >
                  Editar dados
                </Botao>
              </div>
            </>
          )}
        </CartelaConta>
        <CartelaConta icone="telefone" titulo="Contato para compradores" nivel={2} id="contato">
          <ContatoVenda conta={c} aoMudar={(contato) => definir({ ...c, contato })} />
        </CartelaConta>
        <CartelaConta icone="conversa" titulo="WhatsApp" nivel={2} id="whatsapp">
          <WhatsappConta />
        </CartelaConta>
        <CartelaConta icone="pessoas" titulo="Divulgação no Facebook" nivel={2} id="facebook">
          <FacebookConta />
        </CartelaConta>
        <CartelaConta icone="etiqueta" titulo="Seus anúncios" nivel={2} id="anuncios">
          <p>Veja o estado de cada anúncio, pause, marque como vendido ou corrija um recusado.</p>
          <div className="acoes-linha">
            <Link href="/meus-anuncios" className="botao botao--secundario">
              Abrir Meus anúncios
            </Link>
            <Link href="/negociacoes" className="botao botao--secundario">
              Negociações
            </Link>
            <Link href="/favoritos" className="botao botao--secundario">
              Favoritos
            </Link>
          </div>
        </CartelaConta>
        <CartelaConta icone="envelope" titulo="Acesso" nivel={2} id="acesso">
          <dl className="dados">
            <Dado rotulo="E-mail">
              <span className="quebra">{c.email}</span>
            </Dado>
            <Dado rotulo="Confirmação">{c.email_confirmado ? 'E-mail confirmado' : 'E-mail ainda não confirmado'}</Dado>
            <Dado rotulo="Situação">{ESTADOS[c.estado]}</Dado>
            <Dado rotulo="Conta criada em">{dataBr(c.criada_em)}</Dado>
          </dl>
        </CartelaConta>
        <CartelaConta icone="saida" titulo="Sessão" nivel={2} id="sessao">
          <Sessao />
        </CartelaConta>
        <CartelaConta icone="escudo" titulo="Privacidade e dados" nivel={2} id="privacidade">
          <p>Veja o que você aceitou, revogue quando quiser, exporte seus dados ou exclua a conta.</p>
          <div className="acoes-linha">
            <Link href="/privacidade" className="botao botao--secundario">
              Abrir Privacidade
            </Link>
          </div>
        </CartelaConta>
      </div>
    </div>
  );
}
