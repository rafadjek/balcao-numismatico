import { useEffect, useState } from 'react';
import type { z } from 'zod';
import type { Consentimento, ContaPropria } from '@balcao/shared/contratos';
import type { ErroApi } from '../api/cliente';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { AvisoFalha, CartelaCarregando, CartelaConta, ErroCarga, FaixaSuspensa, PedeEntrar, carregarApi, dataBr, dataHoraBr, traduzirErro, useCarga, useEnvio, useFocoApos, type Falha } from './comum';
import { ModalReautenticar } from './Reautenticar';
import { IA_CONSENTIMENTO_VERSAO } from '@balcao/shared/dominio';

type Item = z.infer<typeof Consentimento>;
type Tipo = Item['tipo'];
type Dados = z.infer<typeof ContaPropria>;

const TIPOS: { tipo: Tipo; titulo: string; descricao: string; pagina?: string }[] = [
  { tipo: 'termos', titulo: 'Termos de uso', descricao: 'As regras para anunciar e negociar no Balcão.', pagina: '/termos' },
  { tipo: 'privacidade', titulo: 'Política de privacidade', descricao: 'Como guardamos e usamos os seus dados.', pagina: '/politica-de-privacidade' },
  { tipo: 'contato', titulo: 'Contato para compradores', descricao: 'Deixa o seu telefone ou e-mail de contato aparecer só para quem pedir contato em um anúncio seu.' },
  {
    tipo: 'ia',
    titulo: 'Identificação por foto (IA)',
    descricao: 'Envia só a foto escolhida, reduzida e sem dados do aparelho, ao Google Gemini, para sugerir os dados da peça ou palavras de busca. Nas cotas gratuitas, o Google pode usar e revisar o que recebe.',
  },
];
const AVISO_IA = 'Desligar vale para os próximos usos. O que já foi enviado ao Google não pode ser retirado por nós.';

const versaoBr = (v: string) => {
  const d = /^(?:ia-)?(\d{4}-\d{2}-\d{2})$/.exec(v)?.[1];
  return d ? d.split('-').reverse().join('/') : v;
};

function atual(itens: Item[], tipo: Tipo): Item | undefined {
  let achado: Item | undefined;
  for (const i of itens) if (i.tipo === tipo && (!achado || i.em >= achado.em)) achado = i;
  return achado;
}

type Vigentes = Partial<Record<'termos' | 'privacidade', string>>;

/** Versão em vigor de cada texto legal. Se não carregar, a tela só não oferece "aceitar a versão nova". */
function useVigentes(): Vigentes {
  const [v, setV] = useState<Vigentes>({});
  useEffect(() => {
    const ctl = new AbortController();
    void carregarApi().then(async (api) => {
      const r = await Promise.all((['termos', 'privacidade'] as const).map((tipo) =>
        api.chamar<{ versao: string }>('GET /textos/:tipo', { params: { tipo }, sinal: ctl.signal }).then((x) => [tipo, x.ok ? x.dados.versao : undefined] as const)));
      if (!ctl.signal.aborted) setV(Object.fromEntries(r.filter(([, versao]) => versao)));
    }).catch(() => {});
    return () => ctl.abort();
  }, []);
  return v;
}

function emBreve(e: ErroApi): boolean {
  return e.tipo === 'api' && (e.status === 404 || e.status === 501);
}

interface PropsLinha { tipo: Tipo; titulo: string; descricao: string; pagina?: string; vigente?: string; itens: Item[]; aoMudar: (i: Item[]) => void }

function LinhaConsentimento({ tipo, titulo, descricao, pagina, vigente, itens, aoMudar }: PropsLinha) {
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const nova = useEnvio();
  const { ref: acoes, focar } = useFocoApos();
  const a = atual(itens, tipo);
  const ativo = a?.acao === 'aceitou';
  // Aceitou uma versão que não é mais a vigente (ex.: rascunho-1 depois da 2026-12-05).
  const ehIa = tipo === 'ia';
  const desatualizado = !ehIa && ativo && a && vigente !== undefined && a.versao !== vigente;
  const iaAntiga = ehIa && ativo && a && a.versao !== IA_CONSENTIMENTO_VERSAO;

  async function aceitarNova() {
    if (enviando || nova.enviando) return;   // um envio por vez nesta linha (aceitar a nova × revogar)
    setFalha(null);
    const r = await nova.executar((api) =>
      api.chamar<{ itens: Item[] }>('POST /conta/consentimentos', { corpo: { tipo, versao: vigente, acao: 'aceitou' }, idempotencyKey: crypto.randomUUID() }));
    if (!r) return;
    if (r.ok) {
      aoMudar(r.dados.itens);
      return focar();
    }
    setFalha(traduzirErro(r.erro));
  }

  async function trocar() {
    if (enviando || nova.enviando) return;
    setFalha(null);
    const r = await executar(async (api) => {
      // IA (M2): só se desliga por aqui; ligar é no primeiro uso, junto do aviso completo.
      if (ehIa) return api.chamar<{ itens: Item[] }>('POST /conta/consentimentos', { corpo: { tipo, versao: a?.versao ?? IA_CONSENTIMENTO_VERSAO, acao: 'revogou' }, idempotencyKey: crypto.randomUUID() });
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
          <span>
            {ehIa
              ? a
                ? `${ativo ? 'Ligada' : 'Desligada'} em ${dataBr(a.em)}${ativo ? `, aviso de ${versaoBr(a.versao)}` : ''}`
                : 'Desligada. Você decide no primeiro uso de “Identificar pela foto”.'
              : a
                ? `${ativo ? 'Aceito' : 'Revogado'} em ${dataBr(a.em)}, versão ${versaoBr(a.versao)}`
                : 'Ainda não aceito'}
          </span>
        </p>
        {ehIa && <p className="consentimento__nota">{AVISO_IA}</p>}
        {ehIa && !ativo && a && <p className="consentimento__nota">Para ligar de novo, use “Identificar pela foto” ao anunciar ou na busca: o aviso aparece antes.</p>}
        {iaAntiga && <Aviso tom="aviso">O aviso da identificação por foto mudou. No próximo uso, ele aparece de novo para você aceitar.</Aviso>}
        {desatualizado && (
          <Aviso tom="aviso">
            Há uma versão nova, de {versaoBr(vigente)}.{' '}
            {pagina ? (
              <>
                <Link href={pagina}>Leia a versão nova</Link> e aceite-a.
              </>
            ) : (
              'Aceite a versão nova.'
            )}
          </Aviso>
        )}
        <AvisoFalha falha={falha} />
      </div>
      <div className="botao-grupo" ref={acoes}>
        {desatualizado && (
          <Botao carregando={nova.enviando} textoCarregando="Enviando…" onClick={aceitarNova}>
            Aceitar a versão nova<span className="so-leitor"> {tipo === 'termos' ? 'dos termos de uso' : 'da política de privacidade'}</span>
          </Botao>
        )}
        {ehIa ? (
          ativo && (
            <Botao variante="secundario" carregando={enviando} textoCarregando="Desligando…" onClick={trocar}>
              Desligar a identificação por foto
            </Botao>
          )
        ) : (
          <Botao variante="secundario" carregando={enviando} textoCarregando="Enviando…" onClick={trocar}>
            {ativo ? `Revogar ${titulo.toLowerCase()}` : `Aceitar ${titulo.toLowerCase()}`}
          </Botao>
        )}
      </div>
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
  const vigentes = useVigentes();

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
            <LinhaConsentimento key={t.tipo} {...t} vigente={t.tipo === 'termos' || t.tipo === 'privacidade' ? vigentes[t.tipo] : undefined} itens={itens} aoMudar={(n) => cons.definir({ itens: n })} />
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
