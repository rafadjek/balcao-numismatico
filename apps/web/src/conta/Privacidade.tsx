import { useState } from 'react';
import type { z } from 'zod';
import type { Consentimento, ContaPropria } from '@balcao/shared/contratos';
import type { ErroApi } from '../api/cliente';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { AvisoFalha, CartelaCarregando, CartelaConta, ErroCarga, FaixaSuspensa, PedeEntrar, dataBr, dataHoraBr, traduzirErro, useCarga, useEnvio, type Falha } from './comum';
import { ModalReautenticar } from './Reautenticar';

type Item = z.infer<typeof Consentimento>;
type Tipo = Item['tipo'];
type Dados = z.infer<typeof ContaPropria>;

const TIPOS: { tipo: Tipo; titulo: string; descricao: string }[] = [
  { tipo: 'termos', titulo: 'Termos de uso', descricao: 'As regras para anunciar e negociar no Balcão.' },
  { tipo: 'privacidade', titulo: 'Política de privacidade', descricao: 'Como guardamos e usamos os seus dados.' },
  { tipo: 'contato', titulo: 'Contato por telefone', descricao: 'Deixa o seu telefone aparecer só para quem pedir contato em um anúncio seu.' },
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

  return (
    <>
      <p>Baixe uma cópia dos dados da sua conta. Dá para pedir uma vez por dia.</p>
      {breve && (
        <Aviso tom="info" viva>
          Em breve. A exportação ainda não está ligada neste servidor.
        </Aviso>
      )}
      <AvisoFalha falha={falha} contagem textoLimite="Você já pediu a exportação de hoje." />
      {link && (
        <Aviso tom="sucesso" viva>
          Pronto. O link vale até {dataHoraBr(link.expira_em)}.
        </Aviso>
      )}
      <div className="acoes-linha">
        {link ? (
          <a className="botao botao--primario" href={link.link} download>
            <Icone nome="baixar" tamanho={20} />
            Baixar meus dados
          </a>
        ) : (
          <Botao variante="secundario" carregando={enviando} textoCarregando="Gerando…" onClick={gerar}>
            Pedir exportação
          </Botao>
        )}
      </div>
    </>
  );
}

function Excluir() {
  const [aberto, setAberto] = useState(false);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [breve, setBreve] = useState(false);
  const [agendada, setAgendada] = useState<string | null>(null);
  const { enviando, executar } = useEnvio();

  async function excluir() {
    setAberto(false);
    setFalha(null);
    const r = await executar((api) => api.chamar<{ executar_em: string }>('POST /conta/exclusao'));
    if (!r) return;
    if (r.ok) return setAgendada(r.dados.executar_em);
    if (emBreve(r.erro)) return setBreve(true);
    setFalha(traduzirErro(r.erro));
  }

  async function cancelar() {
    setFalha(null);
    const r = await executar((api) => api.chamar('DELETE /conta/exclusao'));
    if (!r) return;
    if (r.ok) return setAgendada(null);
    setFalha(traduzirErro(r.erro));
  }

  return (
    <>
      <p>A exclusão é agendada. Até o dia marcado você ainda pode cancelar. Seus anúncios saem do ar.</p>
      {breve && (
        <Aviso tom="info" viva>
          Em breve. A exclusão ainda não está ligada neste servidor.
        </Aviso>
      )}
      <AvisoFalha falha={falha} contagem />
      {agendada && (
        <Aviso tom="aviso" viva>
          Exclusão marcada para {dataHoraBr(agendada)}. Até lá, dá para cancelar.
        </Aviso>
      )}
      <div className="acoes-linha">
        {agendada ? (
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
          texto="Digite a sua senha para confirmar. A conta será marcada para exclusão e você ainda poderá cancelar até o dia marcado."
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
  const cons = useCarga<{ itens: Item[] }>('GET /conta/consentimentos');
  const conta = useCarga<Dados>('GET /conta');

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
          <Excluir />
        </CartelaConta>
      </div>
    </div>
  );
}
