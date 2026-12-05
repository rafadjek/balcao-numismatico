import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import type { AnuncioDono } from '@balcao/shared/contratos';
import { formatarReais } from '@balcao/shared/formatos';
import { IA_MSG_INDISPONIVEL, type PecaIa, type SugestaoIa } from '@balcao/shared/dominio';
import type { ErroApi, Resposta } from '../api/cliente';
import { parametros } from '../rotas';
import { useCaminho, navegar } from '../roteador';
import { Botao } from '../ui/Botao';
import { Aviso } from '../ui/Faixas';
import { Icone, type NomeIcone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { AvisoFalha, CartelaCarregando, CartelaConta, ErroCarga, FaixaSuspensa, FolhaConta, PedeEntrar, carregarApi, traduzirErro, useSessao, type Falha } from '../conta/comum';
import { AvisoSemContato } from '../conta/ContatoVenda';
import { EtapaFotos, EtapaPeca, EtapaPreco, EtapaRevisar, Progresso, MAX_DETALHES } from './etapas';
import { FOTOS_MAX, enviarComRepeticao, mensagemErroFoto } from './fotos';
import { prepararFoto } from './reduzir';
import { aplicarSugestao, camposParaConferencia, descricaoComLista, linhasSugestao, textoUsosRestantes, type AplicadosIa } from './ia';
import { CabecaEstimativa, EsperaIa, ModalConsentimentoIa, NaoSabeIa, PinosLote, useIa } from './ia-ui';
import {
  ETAPAS,
  FORM_VAZIO,
  campoDaTela,
  detalhes,
  etapaDoErro,
  fotoDe,
  montarCorpo,
  validarFotos,
  validarPeca,
  validarPrecoEtapa,
  validarTudo,
  type Erros,
  type FotoForm,
  type Formulario,
  type Papel,
  type TipoCatalogo,
} from './regras';

type Anuncio = z.infer<typeof AnuncioDono>;

const TITULOS: { icone: NomeIcone; titulo: string }[] = [
  { icone: 'camera', titulo: 'Fotos da peça' },
  { icone: 'lapis', titulo: 'Sobre a peça' },
  { icone: 'etiqueta', titulo: 'Preço' },
  { icone: 'certo', titulo: 'Revisar e enviar' },
];

const LEGENDAS: { icone: NomeIcone; texto: string }[][] = [
  [
    { icone: 'camera', texto: 'Luz natural, fundo liso e a peça inteira no quadro. Evite o flash: ele cria reflexo.' },
    { icone: 'semFoto', texto: 'Frente e verso são obrigatórios. Fotos de detalhe mostram borda, data e marcas de uso.' },
    { icone: 'escudo', texto: 'A foto é reduzida no seu aparelho e conferida de novo pelo servidor, que remove os dados de localização.' },
  ],
  [
    { icone: 'lapis', texto: 'Tudo o que você preenche aparece como informado pelo vendedor. O Balcão não atesta autenticidade.' },
    { icone: 'info', texto: 'Telefone, e-mail e links não entram no texto. O contato acontece pelo Balcão.' },
  ],
  [
    { icone: 'etiqueta', texto: 'O preço é em reais, com mínimo de R$ 1,00, ou "A combinar".' },
    { icone: 'info', texto: 'O Balcão não calcula frete: envio e pagamento são combinados entre as partes.' },
  ],
  [
    { icone: 'relogio', texto: 'A moderação analisa antes de o anúncio aparecer no site. Você acompanha em Meus anúncios.' },
    { icone: 'lapis', texto: 'Se for recusado, você vê o motivo e pode corrigir e reenviar.' },
  ],
];

type Carga = { fase: 'carregando' } | { fase: 'erro'; falha: Falha } | { fase: 'pronta'; catalogo: TipoCatalogo[]; anuncio: Anuncio | null };

export function formDeAnuncio(a: Anuncio, catalogo: TipoCatalogo[]): Formulario {
  const tipo = catalogo.find((t) => t.tipo === a.tipo);
  const campos: Record<string, string> = {};
  for (const c of tipo?.campos ?? []) {
    const v = a.campos_dominio[c.chave];
    if (v !== undefined && !Array.isArray(v)) campos[c.chave] = typeof v === 'number' ? String(v).replace('.', ',') : String(v);
  }
  const cons = a.campos_dominio.conservacao;
  const fotos: FotoForm[] = [...a.fotos]
    .sort((x, y) => x.ordem - y.ordem)
    .map((x) => ({ chave: x.id, papel: x.papel, estado: 'ok', id: x.id, url: x.url_privada }));
  return {
    ...FORM_VAZIO,
    fotos,
    tipo: a.tipo,
    categoria: a.categoria,
    titulo: a.titulo,
    descricao: a.descricao,
    quantidade: String(a.quantidade),
    replica: a.replica ? 'sim' : a.titulo ? 'nao' : '',
    conservacao: typeof cons === 'string' ? cons : '',
    campos,
    precoModo: a.preco_centavos === null ? (a.estado === 'rascunho' ? '' : 'combinar') : 'valor',
    preco: a.preco_centavos === null ? '' : formatarReais(a.preco_centavos).replace('R$ ', ''),
  };
}

function falhaAnuncio(e: ErroApi): Falha | null {
  if (e.tipo === 'api') {
    const campos: Record<string, string> = {};
    for (const [k, v] of Object.entries(e.campos ?? {})) campos[campoDaTela(k)] = v;
    switch (e.codigo) {
      case 'LIMITE_ANUNCIOS':
        return { tipo: 'geral', codigo: e.codigo, mensagem: 'Você chegou ao limite de anúncios ativos e em análise ao mesmo tempo. Pause, venda ou remova algum para enviar outro. Este rascunho continua salvo.', campos };
      case 'CONTA_INATIVA':
        return { tipo: 'geral', codigo: e.codigo, mensagem: 'Sua conta não pode anunciar agora. Confira a situação da conta e o e-mail em Conta.', campos };
      case 'TRANSICAO_INVALIDA':
        return { tipo: 'geral', codigo: e.codigo, mensagem: 'Este anúncio não está mais como rascunho, então não dá para enviar de novo. Veja o estado dele em Meus anúncios.', campos };
      case 'VERSAO_ALTERADA':
        return { tipo: 'geral', codigo: e.codigo, mensagem: 'Este anúncio mudou desde que você o abriu, por exemplo em outra aba. O que você digitou continua aqui. Já pegamos a versão atual: confira e envie de novo.', campos };
      case 'IDEMPOTENCIA_CONFLITO':
        return { tipo: 'geral', codigo: e.codigo, mensagem: 'Este envio já foi feito com outros dados. Recarregue a página e confira Meus anúncios.', campos };
      case 'FOTO_REPETIDA':
        // A20: a mensagem do servidor diz qual anúncio já tem a foto; aparece na etapa das fotos.
        return { tipo: 'campos', codigo: e.codigo, mensagem: 'Uma das fotos já está em outro anúncio seu. Confira as fotos.', campos: { 'fotos.geral': e.mensagem } };
      case 'VALIDACAO_INCOMPLETA':
      case 'VALIDACAO':
        return { tipo: 'campos', codigo: e.codigo, mensagem: Object.keys(campos).length ? 'Confira os campos destacados.' : 'Faltam campos, fotos ou a declaração. Confira cada etapa.', campos };
    }
  }
  return traduzirErro(e);
}

function primeiroFoco(raiz: HTMLElement | null) {
  const el = raiz?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalido="true"]');
  el?.focus();
  if (el) el.scrollIntoView({ block: 'center', behavior: 'auto' });
}

let contador = 0;
const novaChave = () => `f${Date.now().toString(36)}${(contador++).toString(36)}`;

function Editor({ idInicial, aoNovo, iaDisponivel }: { idInicial: string | null; aoNovo: () => void; iaDisponivel: boolean }) {
  const [carga, setCarga] = useState<Carga>({ fase: 'carregando' });
  const [tentativa, setTentativa] = useState(0);
  const [f, setF] = useState<Formulario>(FORM_VAZIO);
  const [etapa, setEtapa] = useState(1);
  const [erros, setErros] = useState<Erros>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [idAnuncio, setIdAnuncio] = useState<string | null>(idInicial);
  const [versao, setVersao] = useState(1);
  const [ocupado, setOcupado] = useState<'rascunho' | 'enviar' | null>(null);
  const [salvo, setSalvo] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [bloqueado, setBloqueado] = useState<Anuncio | null>(null);
  const [proibidos, setProibidos] = useState<string | null>(null);
  const chaveIdem = useRef(crypto.randomUUID());
  // O servidor processa uma foto por vez por conta (foto_proc_conta): os envios entram em fila.
  const filaFotos = useRef<Promise<unknown>>(Promise.resolve());
  const raiz = useRef<HTMLDivElement>(null);
  const titulo = useRef<HTMLHeadingElement>(null);
  const [focoN, setFocoN] = useState(0);
  const travado = useRef(false);
  const mudou = useRef(false);
  /* IA por foto (M2): sugestão vinda da foto da frente, campos aplicados, pinos do lote e conferência. */
  const ia = useIa<{ sugestao: SugestaoIa }>('POST /ia/anuncio');
  const [iaFoto, setIaFoto] = useState<string | null>(null);
  const [aplicados, setAplicados] = useState<AplicadosIa | null>(null);
  const [mantidos, setMantidos] = useState<number | null>(null);
  const [pecas, setPecas] = useState<PecaIa[]>([]);
  const [listaUsada, setListaUsada] = useState(false);
  const [conferidoIa, setConferidoIa] = useState(false);
  const [iaServidor, setIaServidor] = useState(false);

  useEffect(() => {
    const ctl = new AbortController();
    setCarga({ fase: 'carregando' });
    carregarApi()
      .then(async (api) => {
        const [tp, an] = await Promise.all([
          api.chamar<{ tipos: TipoCatalogo[] }>('GET /tipos-peca', { sinal: ctl.signal }),
          idInicial ? api.chamar<Anuncio>('GET /meus-anuncios/:id', { params: { id: idInicial }, sinal: ctl.signal }) : Promise.resolve(null),
        ]);
        if (!tp.ok) {
          const fl = traduzirErro(tp.erro);
          if (fl) setCarga({ fase: 'erro', falha: fl });
          return;
        }
        if (an && !an.ok) {
          const fl = traduzirErro(an.erro);
          if (fl) setCarga({ fase: 'erro', falha: an.erro.tipo === 'api' && an.erro.status === 404 ? { tipo: 'geral', mensagem: 'Este anúncio não existe ou não é seu.', campos: {} } : fl });
          return;
        }
        const a = an?.ok ? an.dados : null;
        if (a) {
          setVersao(a.versao);
          if (a.estado === 'rascunho') setF(formDeAnuncio(a, tp.dados.tipos));
          else setBloqueado(a);
        }
        setCarga({ fase: 'pronta', catalogo: tp.dados.tipos, anuncio: a });
        // A lista de itens proibidos vem do texto vigente; se não vier, a tela usa a lista curta.
        api.chamar<{ conteudo: string }>('GET /textos/:tipo', { params: { tipo: 'itens-proibidos' }, sinal: ctl.signal }).then((r) => {
          if (r.ok) setProibidos(r.dados.conteudo);
        });
      })
      .catch(() => setCarga({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [idInicial, tentativa]);

  useEffect(() => {
    if (focoN) primeiroFoco(raiz.current);
  }, [focoN]);
  useEffect(() => {
    if (mudou.current) titulo.current?.focus();
    mudou.current = true;
  }, [etapa]);
  // o formulário some depois do envio: o foco vai para "Ver meus anúncios" (sem isso cairia no corpo da página)
  const acoesEnviado = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (enviado) acoesEnviado.current?.querySelector<HTMLElement>('a[href]')?.focus();
  }, [enviado]);

  const catalogo = carga.fase === 'pronta' ? carga.catalogo : [];
  const tipoAtual = catalogo.find((t) => t.tipo === f.tipo);
  const anverso = fotoDe(f, 'anverso');
  const anversoId = anverso?.estado === 'ok' ? (anverso.id ?? null) : null;
  // O servidor guarda a sugestão junto da foto: enquanto ela estiver no anúncio, a conferência é obrigatória (A55).
  const iaExigida = iaServidor || Boolean(iaFoto && f.fotos.some((x) => x.id === iaFoto));

  useEffect(() => {
    if (ia.estado.fase !== 'pronto' || ia.estado.fotoId === iaFoto) return;
    setIaFoto(ia.estado.fotoId);
    setPecas(ia.estado.dados.sugestao.pecas);
    setListaUsada(false);
    setMantidos(null);
    setConferidoIa(false);
  }, [ia.estado, iaFoto]);
  // Trocou ou removeu a frente: a sugestão antiga não vale mais para a foto nova.
  const faseIa = ia.estado.fase;
  const fotoIa = 'fotoId' in ia.estado ? ia.estado.fotoId : null;
  useEffect(() => {
    if (fotoIa && fotoIa !== anversoId && faseIa !== 'consentir') ia.limpar();
    if (iaFoto && iaFoto !== anversoId) setPecas([]);
  }, [anversoId]);

  const set = (p: Partial<Formulario>) => {
    setSalvo(false);
    setF((s) => ({ ...s, ...p }));
    // O erro de um campo some quando a pessoa mexe nele.
    setErros((e) => {
      if (!Object.keys(e).length) return e;
      const n = { ...e };
      for (const k of Object.keys(p)) {
        delete n[k];
        if (k === 'campos') for (const c of Object.keys(n)) if (c.startsWith('campo.')) delete n[c];
        if (k === 'precoModo' || k === 'preco') delete n.preco;
      }
      return n;
    });
  };

  function conferir(v: boolean) {
    setConferidoIa(v);
    setErros((e) => {
      if (!e.conferencia_ia) return e;
      const n = { ...e };
      delete n.conferencia_ia;
      return n;
    });
  }
  function usarSugestoes() {
    if (ia.estado.fase !== 'pronto') return;
    const r = aplicarSugestao(f, ia.estado.dados.sugestao, catalogo);
    setSalvo(false);
    setF(r.form);
    setAplicados((a) => ({ ...(a ?? {}), ...r.aplicados }));
    setMantidos(r.mantidos);
  }
  function usarLista() {
    set({ descricao: descricaoComLista(f.descricao, pecas) });
    setListaUsada(true);
  }

  /* ---------- Fotos ---------- */
  function atualizarFoto(chave: string, p: Partial<FotoForm>) {
    setF((s) => ({ ...s, fotos: s.fotos.map((x) => (x.chave === chave ? { ...x, ...p } : x)) }));
  }
  function removerFoto(chave: string) {
    const alvo = f.fotos.find((x) => x.chave === chave);
    setF((s) => ({ ...s, fotos: s.fotos.filter((x) => x.chave !== chave) }));
    setSalvo(false);
    if (alvo?.url?.startsWith('blob:')) URL.revokeObjectURL(alvo.url);
    if (alvo?.id) void carregarApi().then((api) => api.chamar('DELETE /fotos/:id', { params: { id: alvo.id as string } }));
  }
  async function escolherFoto(papel: Papel, arq: File) {
    if (papel === 'detalhe' && detalhes(f).length >= MAX_DETALHES) return;
    if (f.fotos.length >= FOTOS_MAX && papel === 'detalhe') return;
    const antiga = papel === 'detalhe' ? undefined : fotoDe(f, papel);
    const chave = novaChave();
    setSalvo(false);
    setErros((e) => {
      const n = { ...e };
      delete n[`fotos.${papel}`];
      delete n['fotos.geral'];
      return n;
    });
    setF((s) => ({ ...s, fotos: [...s.fotos.filter((x) => x.chave !== antiga?.chave), { chave, papel, estado: 'preparando' }] }));
    if (antiga?.id) void carregarApi().then((api) => api.chamar('DELETE /fotos/:id', { params: { id: antiga.id as string } }));
    const pronta = await prepararFoto(arq);
    if (!pronta.ok) return atualizarFoto(chave, { estado: 'erro', erro: pronta.mensagem });
    const previa = URL.createObjectURL(pronta.blob);
    atualizarFoto(chave, { estado: 'enviando', url: previa });
    const api = await carregarApi();
    const envio = filaFotos.current.then(() => enviarComRepeticao(() => api.enviarFoto(pronta.blob), (ms) => new Promise((ok) => setTimeout(ok, ms))));
    filaFotos.current = envio.catch(() => undefined);
    const r = await envio;
    if (r.ok) {
      const d = r.dados as { id: string };
      return atualizarFoto(chave, { estado: 'ok', id: d.id });
    }
    const e = r.erro;
    if (e.tipo === 'cancelada') return;
    atualizarFoto(chave, { estado: 'erro', url: undefined, erro: e.tipo === 'api' ? mensagemErroFoto(e.codigo, e.status, e) : e.mensagem });
  }

  /* ---------- Navegação ---------- */
  function ir(n: number) {
    setErros({});
    setFalha(null);
    setEtapa(n);
    window.scrollTo(0, 0);
  }
  function validarEtapa(n: number): Erros {
    if (n === 1) return validarFotos(f, tipoAtual);
    if (n === 2) return validarPeca(f, tipoAtual);
    if (n === 3) return validarPrecoEtapa(f);
    return validarTudo(f, tipoAtual);
  }
  function continuar() {
    const e = validarEtapa(etapa);
    setFalha(null);
    if (Object.keys(e).length) {
      setErros(e);
      return setFocoN((x) => x + 1);
    }
    ir(etapa + 1);
  }

  /* ---------- Salvar e enviar ---------- */
  function mostrarErroApi(e: ErroApi): Falha | null {
    const fl = falhaAnuncio(e);
    if (!fl) return null;
    setFalha(fl);
    if (fl.campos.conferencia_ia) {
      setIaServidor(true);
      fl.campos.conferencia_ia = 'Marque que você conferiu os campos sugeridos pela IA para enviar.';
    }
    if (Object.keys(fl.campos).length) {
      setErros(fl.campos);
      const alvo = etapaDoErro(Object.keys(fl.campos)[0] as string);
      setEtapa(alvo);
      setFocoN((x) => x + 1);
    }
    return fl;
  }

  async function aposVersaoAlterada(alvo: string | null) {
    if (!alvo) return;
    const api = await carregarApi();
    const r = await api.chamar<Anuncio>('GET /meus-anuncios/:id', { params: { id: alvo } });
    if (r.ok) {
      setVersao(r.dados.versao);
      if (r.dados.estado !== 'rascunho') setBloqueado(r.dados);
    }
  }

  /** Cria o rascunho (uma vez) e grava tudo o que está na tela. Devolve a versão nova ou null. */
  async function guardar(paraEnviar: boolean): Promise<{ id: string; versao: number } | null> {
    const e: Erros = paraEnviar ? validarTudo(f, tipoAtual) : { ...validarPeca(f, tipoAtual), ...validarFotos(f, tipoAtual) };
    if (!paraEnviar) {
      // Rascunho aceita o que o contrato aceita: tipo, título e descrição prontos, fotos já enviadas e preço válido, se informado.
      for (const k of ['replica', 'fotos.anverso', 'fotos.reverso']) delete e[k];
      for (const k of Object.keys(e)) if (k.startsWith('campo.')) delete e[k];
      if (f.precoModo === 'valor') Object.assign(e, validarPrecoEtapa(f));
    } else if (iaExigida && !conferidoIa) e.conferencia_ia = 'Marque que você conferiu os campos sugeridos pela IA para enviar.';
    if (Object.keys(e).length) {
      setErros(e);
      setEtapa(etapaDoErro(Object.keys(e)[0] as string));
      setFocoN((x) => x + 1);
      if (!paraEnviar) setFalha({ tipo: 'geral', mensagem: 'Para guardar o rascunho com as fotos, preencha o tipo, o título e a descrição. Seus campos continuam aqui.', campos: {} });
      return null;
    }
    const api = await carregarApi();
    let id = idAnuncio;
    let v = versao;
    if (!id) {
      const c = await api.chamar<Anuncio>('POST /meus-anuncios', { corpo: { tipo: f.tipo, categoria: f.categoria }, idempotencyKey: chaveIdem.current });
      if (!c.ok) {
        if (c.erro.tipo !== 'cancelada') mostrarErroApi(c.erro);
        return null;
      }
      id = c.dados.id;
      v = c.dados.versao;
      setIdAnuncio(id);
      setVersao(v);
    }
    const corpo = montarCorpo(f, tipoAtual, v);
    const r: Resposta<Anuncio> = await api.chamar<Anuncio>('PUT /meus-anuncios/:id', { params: { id }, corpo });
    if (!r.ok) {
      if (r.erro.tipo === 'api' && r.erro.codigo === 'VERSAO_ALTERADA') await aposVersaoAlterada(id);
      if (r.erro.tipo !== 'cancelada') mostrarErroApi(r.erro);
      return null;
    }
    setVersao(r.dados.versao);
    return { id, versao: r.dados.versao };
  }

  async function salvarRascunho() {
    if (travado.current) return;
    travado.current = true;
    setOcupado('rascunho');
    setFalha(null);
    setSalvo(false);
    try {
      const ok = await guardar(false);
      if (ok) {
        setErros({});
        setSalvo(true);
      }
    } finally {
      travado.current = false;
      setOcupado(null);
    }
  }

  async function enviar() {
    if (travado.current) return;
    travado.current = true;
    setOcupado('enviar');
    setFalha(null);
    setSalvo(false);
    try {
      const ok = await guardar(true);
      if (!ok) return;
      const api = await carregarApi();
      let v = ok.versao;
      if (iaExigida) {
        // A55: registra a conferência dos campos sugeridos antes de enviar; nada sai de rascunho sem ela.
        const c = await api.chamar('PUT /meus-anuncios/:id/conferencia-ia', { params: { id: ok.id }, corpo: { campos: camposParaConferencia(f, aplicados), conferido: true, versao: v } });
        if (!c.ok) {
          if (c.erro.tipo === 'api' && c.erro.codigo === 'VERSAO_ALTERADA') await aposVersaoAlterada(ok.id);
          if (c.erro.tipo !== 'cancelada') mostrarErroApi(c.erro);
          return;
        }
        const atual = await api.chamar<Anuncio>('GET /meus-anuncios/:id', { params: { id: ok.id } });
        if (atual.ok) {
          v = atual.dados.versao;
          setVersao(v);
        }
      }
      const r = await api.chamar<{ id: string }>('POST /meus-anuncios/:id/acoes', { params: { id: ok.id }, corpo: { acao: 'enviar', versao: v } });
      if (!r.ok) {
        if (r.erro.tipo === 'api' && r.erro.codigo === 'VERSAO_ALTERADA') await aposVersaoAlterada(ok.id);
        if (r.erro.tipo !== 'cancelada') mostrarErroApi(r.erro);
        return;
      }
      setEnviado(true);
      window.scrollTo(0, 0);
    } finally {
      travado.current = false;
      setOcupado(null);
    }
  }

  /* ---------- Telas ---------- */
  if (carga.fase === 'carregando') return <FolhaConta><CartelaCarregando texto="Abrindo o formulário…" /></FolhaConta>;
  if (carga.fase === 'erro') {
    return (
      <FolhaConta>
        <ErroCarga falha={carga.falha} aoTentar={() => setTentativa((x) => x + 1)} />
        <div className="acoes-linha">
          <Link href="/meus-anuncios" className="botao botao--secundario">Ir para Meus anúncios</Link>
        </div>
      </FolhaConta>
    );
  }
  if (bloqueado) {
    return (
      <FolhaConta>
        <CartelaConta icone="info" titulo="Este anúncio não está em rascunho">
          <p>Só dá para editar um anúncio enquanto ele é rascunho. Em Meus anúncios você retira o anúncio da análise ou corrige um recusado, e ele volta a rascunho.</p>
          <div className="acoes-linha">
            <Link href="/meus-anuncios" className="botao botao--primario">Ir para Meus anúncios</Link>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }
  if (enviado) {
    return (
      <FolhaConta>
        <CartelaConta icone="relogio" titulo="Enviado para análise">
          <p role="status">Seu anúncio está em análise e ainda não aparece no site. A moderação decide e você vê o resultado em Meus anúncios.</p>
          <div className="acoes-linha" ref={acoesEnviado}>
            <Link href="/meus-anuncios" className="botao botao--primario">Ver meus anúncios</Link>
            <button type="button" className="botao botao--secundario" onClick={aoNovo}>Anunciar outra peça</button>
          </div>
        </CartelaConta>
      </FolhaConta>
    );
  }

  const tema = TITULOS[etapa - 1] as (typeof TITULOS)[number];
  const ultima = etapa === ETAPAS.length;
  const legenda = (
    <>
      {(LEGENDAS[etapa - 1] ?? []).map((l) => (
        <p key={l.texto} className="legenda-conta__item">
          <Icone nome={l.icone} tamanho={22} />
          <span>{l.texto}</span>
        </p>
      ))}
    </>
  );
  const resumoErros = Object.keys(erros).length > 0 && falha?.tipo !== 'campos';

  const est = ia.estado;
  // M2: o bloco só aparece com a IA disponível (chave no servidor e canal ligado); um uso já em andamento continua visível
  const mostrarIa = iaDisponivel || est.fase !== 'ocioso' || pecas.length > 0;
  const blocoIa = anversoId && mostrarIa ? (
    <section className="ia" aria-labelledby="ia-titulo">
      <div className="ia__topo">
        <h3 id="ia-titulo">Identificar pela foto</h3>
        <span className="campo__opcional">(opcional)</span>
      </div>
      {est.fase !== 'esperando' && est.fase !== 'pronto' && !(iaFoto === anversoId && pecas.length > 0) && (
        <>
          <p className="ia__texto">A IA olha a frente da peça e sugere o tipo, o título e os dados. Você confere tudo antes de enviar. Se preferir, preencha à mão.</p>
          <div className="ia__acoes">
            <button type="button" className="botao botao--secundario" onClick={() => ia.identificar(anversoId)}>
              <Icone nome="lupaMais" tamanho={20} />
              Identificar pela foto
            </button>
          </div>
        </>
      )}
      {est.fase === 'esperando' && <EsperaIa lento={est.lento} aoCancelar={ia.cancelar} />}
      {est.fase === 'indisponivel' && (
        <Aviso tom="info" viva>
          {IA_MSG_INDISPONIVEL}
          {est.motivo ? ` (${est.motivo.replace(/[.\s]+$/, '')}.)` : ''}
        </Aviso>
      )}
      {est.fase === 'falha' && (
        <Aviso
          tom={est.falha.tipo === 'limite' ? 'aviso' : 'erro'}
          viva
        >
          {est.falha.mensagem}
        </Aviso>
      )}
      {est.fase === 'pronto' && (
        <div className="estimativa">
          <CabecaEstimativa rotulo={est.dados.rotulo} />
          {linhasSugestao(est.dados.sugestao).length > 0 ? (
            <dl className="estimativa__dados">
              {linhasSugestao(est.dados.sugestao).map((l) => (
                <div key={l.campo}>
                  <dt>{l.rotulo}</dt>
                  <dd>{l.valor}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>A IA não reconheceu os dados da peça. Preencha à mão na etapa Peça.</p>
          )}
          <NaoSabeIa itens={est.dados.nao_sabe} />
          {linhasSugestao(est.dados.sugestao).length > 0 && (
            <div className="estimativa__acoes" aria-live="polite">
              {mantidos === null ? (
                <>
                  <Botao onClick={usarSugestoes}>Usar as sugestões</Botao>
                  <button type="button" className="botao-texto" onClick={ia.limpar}>
                    Descartar
                  </button>
                </>
              ) : (
                <Aviso tom="sucesso">
                  Sugestões colocadas na etapa Peça, marcadas para você conferir.
                  {mantidos > 0 ? ` ${mantidos === 1 ? 'Um campo que você já tinha preenchido ficou' : `${mantidos} campos que você já tinha preenchido ficaram`} como estava.` : ''}
                </Aviso>
              )}
            </div>
          )}
          <p className="estimativa__usos">{textoUsosRestantes(est.dados.usos_restantes)}</p>
        </div>
      )}
      {iaFoto === anversoId && (pecas.length > 0 || (est.fase === 'pronto' && est.dados.sugestao.pecas.length > 0)) && (
        <PinosLote src={anverso?.url} pecas={pecas} aoRemover={(n) => setPecas((p) => p.filter((x) => x.n !== n))} aoMover={(n, caixa) => setPecas((p) => p.map((x) => (x.n === n ? { ...x, caixa } : x)))} aoUsarLista={usarLista} usada={listaUsada} />
      )}
      {est.fase === 'consentir' && <ModalConsentimentoIa denovo={est.denovo} enviando={est.enviando} erro={est.erro} aoAceitar={ia.aceitar} aoRecusar={ia.recusar} />}
    </section>
  ) : null;

  return (
    <FolhaConta legenda={legenda}>
      <div className="anunciar" ref={raiz}>
        <h1 className="anunciar__h1">Anunciar uma peça</h1>
        <Progresso etapa={etapa} />
        <section className="cartela-conta" aria-labelledby="etapa-titulo">
          <header className="cartela-conta__topo">
            <span className="janela" aria-hidden="true">
              <Icone nome={tema.icone} tamanho={28} />
            </span>
            <h2 id="etapa-titulo" ref={titulo} tabIndex={-1}>{tema.titulo}</h2>
          </header>
          <form className="cartela-conta__corpo" noValidate onSubmit={(e) => { e.preventDefault(); if (ultima) void enviar(); else continuar(); }}>
            {falha?.tipo === 'campos' && Object.keys(falha.campos).length > 0 && (
              <Aviso tom="erro" viva>{falha.mensagem}</Aviso>
            )}
            {resumoErros && !falha && <Aviso tom="erro" viva>Falta algo nesta etapa. Confira os campos destacados.</Aviso>}
            {etapa === 1 && <EtapaFotos f={f} erros={erros} aoEscolher={(p, a) => void escolherFoto(p, a)} aoRemover={removerFoto} ia={blocoIa} />}
            {etapa === 2 && <EtapaPeca f={f} erros={erros} catalogo={catalogo} set={set} aplicados={aplicados} />}
            {etapa === 3 && <EtapaPreco f={f} erros={erros} set={set} />}
            {etapa === 4 && <AvisoSemContato />}
            {etapa === 4 && <EtapaRevisar f={f} erros={erros} catalogo={catalogo} proibidos={proibidos} set={set} irPara={ir} iaExigida={iaExigida} conferidoIa={conferidoIa} aoConferir={conferir} />}

            <div aria-live="polite">
              {falha && falha.tipo !== 'campos' && (
                <AvisoFalha
                  falha={falha}
                  contagem
                  textoLimite="Muitas tentativas por aqui. O que você digitou continua na tela."
                  acoes={falha.codigo === 'LIMITE_ANUNCIOS' ? <Link href="/meus-anuncios" className="botao botao--secundario botao--compacto">Meus anúncios</Link> : undefined}
                />
              )}
              {salvo && !falha && (
                <Aviso tom="sucesso" viva acoes={<Link href="/meus-anuncios" className="botao botao--secundario botao--compacto">Meus anúncios</Link>}>
                  Rascunho salvo. Você continua de onde parou em Meus anúncios.
                </Aviso>
              )}
            </div>

            <div className="etapa-acoes">
              {ultima ? (
                <Botao type="submit" cheio carregando={ocupado === 'enviar'} textoCarregando="Enviando…">
                  Enviar para análise
                </Botao>
              ) : (
                <Botao type="submit" cheio>
                  Continuar
                </Botao>
              )}
              <Botao variante="secundario" cheio carregando={ocupado === 'rascunho'} textoCarregando="Salvando…" onClick={() => void salvarRascunho()}>
                Salvar rascunho
              </Botao>
              {etapa > 1 && (
                <button type="button" className="botao-texto botao-texto--voltar" onClick={() => ir(etapa - 1)}>
                  <Icone nome="voltar" tamanho={20} />
                  Voltar
                </button>
              )}
            </div>
          </form>
        </section>
      </div>
    </FolhaConta>
  );
}

export default function Anunciar() {
  const caminho = useCaminho();
  const id = parametros('/anunciar/:id', caminho)?.id ?? null;
  const { estado, recarregar } = useSessao();
  const [rodada, setRodada] = useState(0);
  if (estado.fase === 'carregando') return <FolhaConta><CartelaCarregando texto="Conferindo sua conta…" /></FolhaConta>;
  if (estado.fase === 'erro') return <FolhaConta><ErroCarga falha={estado.falha} aoTentar={recarregar} /></FolhaConta>;
  const s = estado.sessao;
  if (s.visitante || s.escopo !== 'completo') return <PedeEntrar texto="Para anunciar uma peça você precisa de uma conta. Entre ou crie a sua, é rápido." />;
  if (s.suspensao) {
    return (
      <FolhaConta>
        <FaixaSuspensa motivo={s.suspensao.motivo} fim={s.suspensao.fim} />
        <p>Enquanto a conta estiver suspensa, não dá para criar nem enviar anúncios.</p>
        <div className="acoes-linha">
          <button type="button" className="botao botao--secundario" onClick={() => navegar('/conta')}>Ir para Conta</button>
        </div>
      </FolhaConta>
    );
  }
  return <Editor key={`${id ?? 'novo'}-${rodada}`} idInicial={id} iaDisponivel={s.ia_disponivel === true} aoNovo={() => { setRodada((x) => x + 1); if (id) navegar('/anunciar'); }} />;
}
