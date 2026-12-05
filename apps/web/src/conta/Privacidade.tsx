import { useState } from 'react';
import type { z } from 'zod';
import type { Consentimento, ContaPropria } from '@balcao/shared/contratos';
import type { ErroApi } from '../api/cliente';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { AvisoFalha, CartelaCarregando, CartelaConta, ErroCarga, FaixaSuspensa, PedeEntrar, dataBr, dataHoraBr, traduzirErro, useCarga, useEnvio, useFocoApos, type Falha } from './comum';
import { ModalReautenticar } from './Reautenticar';

type Item = z.infer<typeof Consentimento>;
type Tipo = Item['tipo'];
type Dados = z.infer<typeof ContaPropria>;

const TIPOS: { tipo: Tipo; titulo: string; descricao: string }[] = [
  { tipo: 'termos', titulo: 'Termos de uso', descricao: 'As regras para anunciar e negociar no Balcão.' },
  { tipo: 'privacidade', titulo: 'Política de privacidade', descricao: 'Como guardamos e usamos os seus dados.' },
  { tipo: 'contato', titulo: 'Contato para compradores', descricao: 'Deixa o seu telefone ou e-mail de contato aparecer só para quem pedir contato em um anúncio seu.' },
];

const versaoBr = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('/') : v);

function atual(itens: Item[], tipo: Tipo): Item | undefined {
  let achado: Item | undefined;
  for (const i of itens) if (i.tipo === tipo && (!achado || i.em >= achado.em)) achado = i;
  return achado;
}

function emBreve(e: ErroApi): boolean {
  return e.tipo === 'api' && (e.status === 404 || e.status === 501);
}

function LinhaConsentimento({ tipo, titulo, descricao, itens, aoMudar }: { tipo: Tipo; titulo: string; descricao: string; itens: Item[]; aoMudar: (i: Item[]) => void }) {
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const a = atual(itens, tipo);
  const ativo = a?.acao === 'aceitou';

  async function trocar() {
    setFalha(null);
    const r = await executar(async (api) => {
      // A versão vem sempre do texto vigente (o consentimento de contato segue a Política de privacidade).
      const t = await api.chamar<{ versao: string }>('GET /textos/:tipo', { params: { tipo: tipo === 'contato' ? 'privacidade' : tipo } });
      if (!t.ok) return t;
      const versao = ativo && a ? a.versao : t.dados.versao;
      return api.chamar<{ itens: Item[] }>('POST /conta/consentimentos', {
        corpo: { tipo, versao, acao: ativo ? 'revogou' : 'aceitou' },
        idempotencyKey: crypto.randomUUID(),
      });
    });
    if (!r) return;
    if (r.ok) return aoMudar(r.dados.itens);
    setFalha(traduzirErro(r.erro));
  }

  return (
    <li className="consentimento">
      <div className="consentimento__texto">
        <h3>{titulo}</h3>
        <p>{descricao}</p>
        <p className={`consentimento__estado${ativo ? ' consentimento__estado--ativo' : ''}`}>
          <Icone nome={ativo ? 'certo' : 'errado'} tamanho={20} />
          <span>{a ? `${ativo ? 'Aceito' : 'Revogado'} em ${dataBr(a.em)}, versão ${versaoBr(a.versao)}` : 'Ainda não aceito'}</span>
        </p>
        <AvisoFalha falha={falha} />
      </div>
      <Botao variante="secundario" carregando={enviando} textoCarregando="Enviando…" onClick={trocar}>
        {ativo ? `Revogar ${titulo.toLowerCase()}` : `Aceitar ${titulo.toLowerCase()}`}
      </Botao>
    </li>
  );
}

function Exportar() {
  const [falha, setFalha] = useState<Falha | null>(null);
  const [breve, setBreve] = useState(false);
  const [link, setLink] = useState<{ link: string; expira_em: string } | null>(null);
  const { enviando, executar } = useEnvio();

  async function gerar() {
    setFalha(null);
    const r = await executar((api) => api.chamar<{ link: string; expira_em: string }>('POST /conta/exportacoes'));
    if (!r) return;
    if (r.ok) return setLink(r.dados);
    if (emBreve(r.erro)) return setBreve(true);
    setFalha(traduzirErro(r.erro));
  }

  const limite = falha?.tipo === 'limite';
  return (
    <>
      <p>Baixe uma cópia dos dados da sua conta: perfil, anúncios, interesses, avaliações e o que você aceitou. O arquivo é só seu e o link vale por 24 horas. Dá para pedir uma vez por dia.</p>
      {breve && (
        <Aviso tom="info" viva>
          Em breve. A exportação ainda não está ligada neste servidor.
        </Aviso>
      )}
      {limite ? (
        <Aviso tom="aviso" viva>
          Você já pediu a exportação de hoje. {falha?.tentarEm ? `O próximo pedido vale a partir de ${dataHoraBr(falha.tentarEm)}.` : 'Dá para pedir de novo amanhã.'}
        </Aviso>
      ) : (
        <AvisoFalha falha={falha} />
      )}
      {enviando && (
        <p className="estado-preparo" role="status">
          <Icone nome="relogio" tamanho={20} />
          <span>Preparando o seu arquivo. Isso leva alguns instantes.</span>
        </p>
      )}
      {link && (
        <Aviso tom="sucesso" viva>
          Arquivo pronto. O link vale por 24 horas, até {dataHoraBr(link.expira_em)}.
        </Aviso>
      )}
      <div className="acoes-linha">
        {link ? (
          <a className="botao botao--primario" href={link.link} download>
            <Icone nome="baixar" tamanho={20} />
            Baixar meus dados
          </a>
        ) : (
          <Botao variante="secundario" carregando={enviando} textoCarregando="Preparando…" onClick={gerar}>
            Pedir exportação
          </Botao>
        )}
      </div>
    </>
  );
}

function Excluir({ emExclusao, aoExecutada }: { emExclusao: boolean; aoExecutada: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [breve, setBreve] = useState(false);
  const [agendada, setAgendada] = useState<string | null>(null);
  const [cancelada, setCancelada] = useState(false);
  const { enviando, executar } = useEnvio();
  const { ref: acoes, focar } = useFocoApos();
  const marcada = !cancelada && (agendada !== null || emExclusao);

  async function excluir() {
    setAberto(false);
    setFalha(null);
    const r = await executar((api) => api.chamar<{ executar_em: string }>('POST /conta/exclusao'));
    if (!r) return;
    if (r.ok) {
      setCancelada(false);
      focar(); // "Excluir minha conta" vira "Cancelar a exclusão"
      return setAgendada(r.dados.executar_em);
    }
    if (emBreve(r.erro)) return setBreve(true);
    setFalha(traduzirErro(r.erro));
  }

  async function cancelar() {
    setFalha(null);
    const r = await executar((api) => api.chamar('DELETE /conta/exclusao'));
    if (!r) return;
    if (r.ok) {
      setAgendada(null);
      focar();
      return setCancelada(true);
    }
    if (r.erro.tipo === 'api' && (r.erro.codigo === 'EXCLUSAO_EXECUTANDO' || r.erro.codigo === 'NAO_AUTENTICADO')) return aoExecutada();
    setFalha(traduzirErro(r.erro));
  }

  return (
    <>
      <p>A exclusão tem uma carência de 7 dias, e até o último dia você pode cancelar. Desde o pedido, seus anúncios saem do ar e o seu contato fica bloqueado.</p>
      <div className="exclusao-listas">
        <div>
          <h3>O que some no fim da carência</h3>
          <ul>
            <li>E-mail e telefone</li>
            <li>Fotos, alertas, interesses e favoritos</li>
            <li>Todos os seus anúncios</li>
          </ul>
        </div>
        <div>
          <h3>O que fica</h3>
          <ul>
            <li>Avaliações que você escreveu, sem o seu nome</li>
            <li>Registros de moderação</li>
            <li>Uma marca “não contatar”, guardada só como código embaralhado</li>
          </ul>
        </div>
      </div>
      {breve && (
        <Aviso tom="info" viva>
          Em breve. A exclusão ainda não está ligada neste servidor.
        </Aviso>
      )}
      <AvisoFalha falha={falha} contagem />
      {cancelada && (
        <Aviso tom="sucesso" viva>
          Exclusão cancelada. A sua conta segue ativa. Anúncios pausados por outro motivo continuam pausados.
        </Aviso>
      )}
      {marcada && (
        <Aviso tom="aviso" viva>
          {agendada ? `Exclusão agendada para ${dataBr(agendada)}. Até lá, dá para cancelar.` : 'A sua conta está marcada para exclusão. Dá para cancelar até o fim da carência de 7 dias.'}
        </Aviso>
      )}
      <div className="acoes-linha" ref={acoes}>
        {marcada ? (
          <Botao variante="secundario" carregando={enviando} textoCarregando="Cancelando…" onClick={cancelar}>
            Cancelar a exclusão
          </Botao>
        ) : (
          <Botao variante="perigo" carregando={enviando} textoCarregando="Enviando…" onClick={() => setAberto(true)}>
            Excluir minha conta
          </Botao>
        )}
      </div>
      {aberto && (
        <ModalReautenticar
          titulo="Excluir a conta?"
          texto="Digite a sua senha para confirmar. A conta fica marcada por 7 dias, os seus anúncios saem do ar agora e você pode cancelar até o último dia."
          botao="Excluir minha conta"
          perigo
          aoConcluir={excluir}
          aoFechar={() => setAberto(false)}
        />
      )}
    </>
  );
}

export default function Privacidade() {
  const [executada, setExecutada] = useState(false);
  const cons = useCarga<{ itens: Item[] }>('GET /conta/consentimentos');
  const conta = useCarga<Dados>('GET /conta');

  async function sairDaConta() {
    const api = await import('../api/cliente');
    api.definirCsrf(null);
    setExecutada(true);
    void api.sessao();
  }

  if (executada) {
    return (
      <div className="simples">
        <h1>Sua conta foi excluída</h1>
        <p>A exclusão já foi executada e você saiu da conta. Os dados pessoais foram removidos, menos o que a Política de privacidade diz que fica.</p>
        <Link href="/" className="botao botao--primario">
          Ir para o início
        </Link>
      </div>
    );
  }
  if (cons.estado.fase === 'carregando') return <CartelaCarregando texto="Carregando os seus consentimentos…" />;
  if (cons.estado.fase === 'visitante') return <PedeEntrar texto="Os seus consentimentos ficam na conta. Entre para ver, revogar, exportar ou excluir." />;
  if (cons.estado.fase === 'erro') {
    return (
      <div className="pagina-conta">
        <h1>Privacidade</h1>
        <ErroCarga falha={cons.estado.falha} aoTentar={cons.recarregar} />
      </div>
    );
  }
  const itens = cons.estado.dados.itens;
  const susp = conta.estado.fase === 'ok' ? conta.estado.dados.suspensao : null;
  return (
    <div className="pagina-conta">
      <h1>Privacidade</h1>
      {susp && <FaixaSuspensa motivo={susp.motivo} fim={susp.fim} />}
      <CartelaConta icone="escudo" titulo="O que você aceitou" nivel={2} id="consentimentos">
        <p>Revogar é tão simples quanto aceitar: um toque, sem confirmação extra.</p>
        <p>
          Leia a <Link className="nao-quebra" href="/politica-de-privacidade">Política de privacidade</Link> e os <Link className="nao-quebra" href="/termos">Termos de uso</Link>.
        </p>
        <ul className="consentimentos">
          {TIPOS.map((t) => (
            <LinhaConsentimento key={t.tipo} {...t} itens={itens} aoMudar={(n) => cons.definir({ itens: n })} />
          ))}
        </ul>
      </CartelaConta>
      <div className="grade-conta">
        <CartelaConta icone="baixar" titulo="Exportar meus dados" nivel={2} id="exportar">
          <Exportar />
        </CartelaConta>
        <CartelaConta icone="lixeira" titulo="Excluir a conta" nivel={2} id="excluir">
          <Excluir emExclusao={conta.estado.fase === 'ok' && conta.estado.dados.estado === 'em_exclusao'} aoExecutada={() => void sairDaConta()} />
        </CartelaConta>
      </div>
    </div>
  );
}
