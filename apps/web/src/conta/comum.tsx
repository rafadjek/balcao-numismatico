import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DadosSessao, ErroApi, Resposta } from '../api/cliente';
import { Aviso } from '../ui/Faixas';
import { Icone, type NomeIcone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { ROTULO_MOTIVO } from '../moderacao/regras';

/** Carrega o apiClient só quando uma tela de conta precisa dele (Zod e contratos ficam fora da primeira tela). */
export const carregarApi = () => import('../api/cliente');

/* ---------- Datas e tempo ---------- */
const FUSO = 'America/Sao_Paulo';
export function dataBr(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));
}
export function dataHoraBr(iso: string): string {
  const d = new Date(iso);
  const h = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' }).format(d);
  return `${dataBr(iso)} às ${h}`;
}
export function minSeg(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Segundos que faltam até `tentarEm`; vira 0 quando pode tentar de novo. */
export function useContagem(tentarEm?: string): number {
  const alvo = tentarEm ? new Date(tentarEm).getTime() : 0;
  const falta = () => Math.max(0, Math.ceil((alvo - Date.now()) / 1000));
  const [s, setS] = useState(falta);
  useEffect(() => {
    setS(falta());
    if (!alvo) return;
    const t = window.setInterval(() => {
      const r = falta();
      setS(r);
      if (r === 0) window.clearInterval(t);
    }, 1000);
    return () => window.clearInterval(t);
  }, [alvo]);
  return s;
}

/* ---------- Erros ---------- */
export type TipoFalha = 'rede' | 'limite' | 'indisponivel' | 'reauth' | 'credencial' | 'servidor' | 'campos' | 'geral';
export interface Falha {
  tipo: TipoFalha;
  codigo?: string;
  mensagem: string;
  campos: Record<string, string>;
  tentarEm?: string;
}

export const TEXTO_REAUTH =
  'Não conseguimos confirmar sua identidade agora. Por segurança, sua sessão foi encerrada e nada foi alterado. Tente entrar novamente em alguns minutos.';

export function traduzirErro(e: ErroApi): Falha | null {
  switch (e.tipo) {
    case 'cancelada':
      return null;
    case 'rede':
      return { tipo: 'rede', mensagem: 'Não deu para falar com o servidor. Confira a conexão. O que você digitou continua aqui; tente de novo.', campos: {} };
    case 'resposta_invalida':
      return { tipo: 'servidor', mensagem: 'O servidor não respondeu como esperado. O que você digitou continua aqui; tente de novo em instantes.', campos: {} };
    case 'validacao': {
      const campos: Record<string, string> = {};
      for (const k of Object.keys(e.campos)) campos[k.replace(/^corpo\./, '')] = 'Confira este campo.';
      return { tipo: 'campos', mensagem: 'Confira os campos destacados.', campos };
    }
    case 'api': {
      const campos: Record<string, string> = {};
      for (const [k, v] of Object.entries(e.campos ?? {})) campos[k.replace(/^corpo\./, '')] = v;
      if (e.codigo === 'LIMITE_ATINGIDO') return { tipo: 'limite', codigo: e.codigo, mensagem: 'Muitas tentativas por aqui. Por segurança, pedimos uma pausa.', campos, tentarEm: e.tentarEm };
      if (e.codigo === 'REAUTENTICACAO_INCOMPLETA') return { tipo: 'reauth', codigo: e.codigo, mensagem: e.mensagem || TEXTO_REAUTH, campos };
      if (e.codigo === 'CREDENCIAL_INVALIDA') return { tipo: 'credencial', codigo: e.codigo, mensagem: 'E-mail ou senha incorretos. Confira e tente de novo.', campos };
      if (e.status === 503) return { tipo: 'indisponivel', codigo: e.codigo, mensagem: 'O serviço está fora do ar agora. O que você digitou continua aqui; tente de novo em alguns minutos.', campos };
      if (e.status >= 500) return { tipo: 'servidor', codigo: e.codigo, mensagem: 'Algo falhou do nosso lado. Tente de novo em instantes.', campos };
      return { tipo: Object.keys(campos).length ? 'campos' : 'geral', codigo: e.codigo, mensagem: e.mensagem, campos };
    }
  }
}

/** Aviso de erro de envio. O texto diz o problema e a saída; 429 e reautenticação têm tratamento próprio. */
export function AvisoFalha({ falha, acoes, textoLimite, contagem = false }: { falha: Falha | null; acoes?: ReactNode; textoLimite?: string; contagem?: boolean }) {
  const restante = useContagem(falha?.tipo === 'limite' ? falha.tentarEm : undefined);
  if (!falha) return null;
  if (falha.tipo === 'campos' && Object.keys(falha.campos).length) return null; // o erro aparece junto de cada campo
  const extra =
    falha.tipo === 'reauth' ? (
      <Link href="/entrar" className="botao botao--secundario botao--compacto">
        Entrar
      </Link>
    ) : (
      acoes
    );
  const base = falha.tipo === 'limite' && textoLimite ? textoLimite : falha.mensagem;
  const volta = contagem && falha.tipo === 'limite' ? (restante > 0 ? ` Volta em ${minSeg(restante)}.` : ' Já dá para tentar de novo.') : '';
  return (
    <Aviso tom={falha.tipo === 'limite' ? 'aviso' : 'erro'} viva acoes={extra}>
      {base}
      {volta}
    </Aviso>
  );
}

/** Impede o segundo clique e devolve o resultado só uma vez. */
export function useEnvio() {
  const [enviando, setEnviando] = useState(false);
  const trava = useRef(false);
  async function executar<T>(f: (api: typeof import('../api/cliente')) => Promise<Resposta<T>>): Promise<Resposta<T> | null> {
    if (trava.current) return null;
    trava.current = true;
    setEnviando(true);
    try {
      const api = await carregarApi();
      const r = await f(api);
      if (!r.ok && r.erro.tipo === 'api' && r.erro.codigo === 'REAUTENTICACAO_INCOMPLETA') api.definirCsrf(null);
      return r;
    } finally {
      trava.current = false;
      setEnviando(false);
    }
  }
  return { enviando, executar };
}

/** Foco no primeiro campo com erro depois de cada tentativa. */
export function useFocoNoErro() {
  const ref = useRef<HTMLFormElement>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (n) ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [n]);
  return { ref, focar: () => setN((x) => x + 1) };
}

/**
 * Quando a ação troca o botão focado por outro (ex.: "Excluir" vira "Cancelar a exclusão"), o foco cairia no corpo
 * da página e o próximo Tab recomeçaria do topo. `focar()` leva o foco ao primeiro controle da área marcada com `ref`.
 */
export function useFocoApos<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (n) ref.current?.querySelector<HTMLElement>('button:not([disabled]), a[href], input:not([type="hidden"])')?.focus();
  }, [n]);
  return { ref, focar: () => setN((x) => x + 1) };
}

/* ---------- Sessão ---------- */
export type EstadoSessao = { fase: 'carregando' } | { fase: 'erro'; falha: Falha } | { fase: 'pronta'; sessao: DadosSessao };

export function useSessao() {
  const [estado, setEstado] = useState<EstadoSessao>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setEstado({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.sessao(ctl.signal))
      .then((r) => {
        if (r.ok) setEstado({ fase: 'pronta', sessao: r.dados });
        else {
          const f = traduzirErro(r.erro);
          if (f) setEstado({ fase: 'erro', falha: f });
        }
      })
      .catch(() => setEstado({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [n]);
  return { estado, recarregar: () => setN((x) => x + 1), definir: setEstado };
}

/** Só aceita caminho interno, para o parâmetro `voltar` nunca levar para fora do site. */
export function destinoSeguro(valor: string | null, padrao: string): string {
  return valor && /^\/(?!\/)[\w\-/]*$/.test(valor) ? valor : padrao;
}

/* ---------- Casca visual: a cartela de papelão com a janela redonda ---------- */
interface PropsCartela {
  icone: NomeIcone;
  titulo: string;
  nivel?: 1 | 2;
  children: ReactNode;
  id?: string;
}

export function CartelaConta({ icone, titulo, nivel = 1, children, id }: PropsCartela) {
  const Titulo = nivel === 1 ? 'h1' : 'h2';
  return (
    <section className="cartela-conta" aria-labelledby={`${id ?? 'cc'}-titulo`} id={id}>
      <header className="cartela-conta__topo">
        <span className="janela" aria-hidden="true">
          <Icone nome={icone} tamanho={28} />
        </span>
        <Titulo id={`${id ?? 'cc'}-titulo`}>{titulo}</Titulo>
      </header>
      <div className="cartela-conta__corpo">{children}</div>
    </section>
  );
}

/** Página de formulário: cartela à esquerda e, em tela larga, a legenda ao lado, em texto simples. */
export function FolhaConta({ children, legenda }: { children: ReactNode; legenda?: ReactNode }) {
  return (
    <div className={`folha-conta${legenda ? ' folha-conta--legenda' : ''}`}>
      <div className="folha-conta__principal">{children}</div>
      {legenda && <aside className="legenda-conta">{legenda}</aside>}
    </div>
  );
}

/** Carregando no formato da cartela: janela redonda e duas linhas. Depois de 8 s o texto avisa. */
export function CartelaCarregando({ texto }: { texto: string }) {
  const [demorou, setDemorou] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setDemorou(true), 8000);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="cartela-conta cartela-conta--esqueleto" role="status">
      <div className="cartela-conta__topo">
        <span className="janela" aria-hidden="true" />
        <div className="esqueleto__linha" />
      </div>
      <div className="cartela-conta__corpo">
        <div className="esqueleto__linha" aria-hidden="true" />
        <div className="esqueleto__linha esqueleto__linha--curta" aria-hidden="true" />
        <p className="carregando__texto">{demorou ? 'Está demorando mais que o normal. Continuamos tentando.' : texto}</p>
      </div>
    </div>
  );
}

/** Faixa de conta suspensa: motivo e prazo, quando o contrato trouxer. */
export function FaixaSuspensa({ motivo, fim }: { motivo: string; fim: string | null }) {
  return (
    <Aviso tom="aviso">
      Conta suspensa: {ROTULO_MOTIVO[motivo] ?? motivo}
      {/[.!?]$/.test(motivo) ? '' : '.'}
      {fim ? ` Você volta ao normal em ${dataBr(fim)}.` : ' A moderação não informou um prazo.'} Você pode ver seus dados, exportar e excluir a conta.
    </Aviso>
  );
}

/** Estado de quem não entrou. */
export function PedeEntrar({ texto }: { texto: string }) {
  return (
    <FolhaConta>
      <CartelaConta icone="usuario" titulo="Entre para continuar">
        <p>{texto}</p>
        <div className="acoes-linha">
          <Link href="/entrar" className="botao botao--primario">
            Entrar
          </Link>
          <Link href="/cadastro" className="botao botao--secundario">
            Criar conta
          </Link>
        </div>
      </CartelaConta>
    </FolhaConta>
  );
}

export const MSG_SENHA_CURTA = 'A senha precisa de pelo menos 12 caracteres. Pode ser uma frase longa.';
export const MSG_SENHA_LONGA = 'A senha pode ter até 128 caracteres.';
export const MSG_SENHA_VAZIA = 'Digite a sua senha.';
export const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* ---------- Carga de uma rota GET ---------- */
export type Carga<T> = { fase: 'carregando' } | { fase: 'visitante' } | { fase: 'erro'; falha: Falha } | { fase: 'ok'; dados: T };

export function useCarga<T>(id: string) {
  const [estado, setEstado] = useState<Carga<T>>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setEstado({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<T>(id, { sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setEstado({ fase: 'ok', dados: r.dados });
        if (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_AUTENTICADO') return setEstado({ fase: 'visitante' });
        const f = traduzirErro(r.erro);
        if (f) setEstado({ fase: 'erro', falha: f });
      })
      .catch(() => setEstado({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [id, n]);
  return { estado, recarregar: () => setN((x) => x + 1), definir: (d: T) => setEstado({ fase: 'ok', dados: d }) };
}

/** Erro ao carregar: diz o problema e oferece tentar de novo. */
export function ErroCarga({ falha, aoTentar }: { falha: Falha; aoTentar: () => void }) {
  return (
    <Aviso
      tom="erro"
      viva
      acoes={
        <button type="button" className="botao botao--secundario botao--compacto" onClick={aoTentar}>
          Tentar de novo
        </button>
      }
    >
      {falha.tipo === 'rede' ? 'Não deu para carregar. Confira a conexão.' : falha.tipo === 'indisponivel' ? 'O serviço está fora do ar agora. Tente de novo em alguns minutos.' : falha.mensagem}
    </Aviso>
  );
}

/* ---------- Versão vigente dos textos legais (GET /textos/:tipo) ---------- */
export interface VersoesTextos {
  termos: string;
  privacidade: string;
}
export type EstadoVersoes = { fase: 'carregando' } | { fase: 'erro'; falha: Falha } | { fase: 'pronta'; versoes: VersoesTextos };

export function useVersoes() {
  const [estado, setEstado] = useState<EstadoVersoes>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setEstado({ fase: 'carregando' });
    carregarApi()
      .then(async (api) => {
        const [t, p] = await Promise.all([
          api.chamar<{ versao: string }>('GET /textos/:tipo', { params: { tipo: 'termos' }, sinal: ctl.signal }),
          api.chamar<{ versao: string }>('GET /textos/:tipo', { params: { tipo: 'privacidade' }, sinal: ctl.signal }),
        ]);
        if (t.ok && p.ok) return setEstado({ fase: 'pronta', versoes: { termos: t.dados.versao, privacidade: p.dados.versao } });
        const erro = !t.ok ? t.erro : !p.ok ? p.erro : null;
        const f = erro ? traduzirErro(erro) : null;
        if (f) setEstado({ fase: 'erro', falha: f });
      })
      .catch(() => setEstado({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar os textos. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [n]);
  return { estado, recarregar: () => setN((x) => x + 1) };
}
