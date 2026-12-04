import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import type { ListaAnunciosDono } from '@balcao/shared/contratos';
import type { ErroApi } from '../api/cliente';
import { AreaTexto } from '../ui/AreaTexto';
import { Botao } from '../ui/Botao';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Aviso, FaixaEstado, type EstadoAnuncio } from '../ui/Faixas';
import { ListaCarregando } from '../ui/Carregando';
import { Link } from '../ui/Link';
import { navegar } from '../roteador';
import { FormVenda, ListaInteressados } from '../negocio/Interessados';
import { AvisoFalha, ErroCarga, PedeEntrar, carregarApi, dataBr, dataHoraBr, traduzirErro, type Falha } from '../conta/comum';
import { CONFIRMACAO, MOTIVO_PAUSA_DONO, ROTULO_ACAO, TEXTO_PAUSA, acoesPermitidas, limiteDesfazer, temPausaBloqueante, type AcaoId, type ItemMeu } from '../anunciar/acoes';

type Item = z.infer<typeof ListaAnunciosDono>['itens'][number];

const FAIXA: Record<Item['estado'], EstadoAnuncio> = {
  rascunho: 'rascunho',
  pendente: 'analise',
  ativo: 'ativo',
  recusado: 'recusado',
  pausado: 'pausado',
  vendido: 'vendida',
  removido: 'removido',
};

function detalheFaixa(i: Item): string {
  switch (i.estado) {
    case 'rascunho':
      return '. Ainda não foi enviado para análise.';
    case 'pendente':
      return ` desde ${dataHoraBr(i.atualizado_em)}. Ainda não aparece no site.`;
    case 'ativo':
      return '. Aparece no site.';
    case 'recusado':
      return `: ${i.decisao_recente?.motivo ?? 'a moderação não informou o motivo.'}`;
    case 'pausado':
      return '. Ninguém vê este anúncio.';
    case 'vendido':
      return ` em ${dataBr(i.atualizado_em)}.`;
    case 'removido':
      return i.decisao_recente ? `: ${i.decisao_recente.motivo}` : '.';
  }
}

const OK_ACAO: Partial<Record<AcaoId, string>> = {
  pausar: 'Anúncio pausado. Ninguém o vê até você reativar.',
  reativar: 'Anúncio reativado.',
  vender: 'Anúncio marcado como vendido. Você pode desfazer por 7 dias.',
  desfazer: 'Venda desfeita.',
  remover: 'Anúncio removido.',
  descartar: 'Rascunho descartado.',
  retirar: 'Anúncio retirado da análise. Ele voltou a ser rascunho.',
};

/** Texto do erro de uma ação. A decisão é pelo código; 409 de versão pede recarregar. */
function erroAcao(e: ErroApi): { falha: Falha | null; recarregar: boolean } {
  if (e.tipo === 'api') {
    const base = { tipo: 'geral' as const, codigo: e.codigo, campos: {} };
    switch (e.codigo) {
      case 'VERSAO_ALTERADA':
        return { falha: { ...base, mensagem: 'Este anúncio mudou desde que você abriu a lista, por exemplo em outra aba ou pela moderação.' }, recarregar: true };
      case 'TRANSICAO_INVALIDA':
        return { falha: { ...base, mensagem: 'O estado deste anúncio mudou e esta ação não vale mais.' }, recarregar: true };
      case 'PRAZO_DESFAZER_EXPIRADO':
        return { falha: { ...base, mensagem: 'O prazo de 7 dias para desfazer a venda terminou.' }, recarregar: false };
      case 'COMPRADOR_JA_CONFIRMOU':
        return { falha: { ...base, mensagem: 'O comprador já confirmou a compra, então não dá para desfazer a venda.' }, recarregar: false };
      case 'PAUSA_BLOQUEIA_VENDA':
      case 'PAUSA_SO_MODERADOR':
      case 'PAUSA_EXCLUSAO_BLOQUEIA':
        return { falha: { ...base, mensagem: 'Há uma pausa da moderação, de denúncia ou da conta. Só a moderação libera.' }, recarregar: true };
      case 'LIMITE_ANUNCIOS':
        return { falha: { ...base, mensagem: 'Você chegou ao limite de anúncios ativos e em análise. Pause, venda ou remova algum antes.' }, recarregar: false };
      case 'CONTA_INATIVA':
        return { falha: { ...base, mensagem: 'Sua conta não pode fazer isso agora. Confira a situação em Conta.' }, recarregar: false };
      case 'EDICAO_SENSIVEL_PENDENTE':
        return { falha: { ...base, mensagem: 'O anúncio foi editado depois da aprovação e precisa de nova análise antes de voltar ao ar.' }, recarregar: false };
      case 'FOTO_REPETIDA':
      {
        // A mensagem do servidor traz o #NUM do anúncio que já usa a foto. Anúncio vendido não troca foto: só encerrar o outro.
        const cod = /#NUM-\d+/.exec(e.mensagem)?.[0];
        return { falha: { ...base, mensagem: `A mesma foto está ${cod ? `no anúncio ${cod}` : 'em outro anúncio seu'}, que continua aberto. Encerre aquele anúncio e desfaça a venda de novo.` }, recarregar: false };
      }
      case 'CONTESTACAO_DUPLICADA':
        return { falha: { ...base, mensagem: 'Você já contestou esta decisão. Aguarde a revisão.' }, recarregar: false };
      case 'PRAZO_CONTESTACAO_EXPIRADO':
        return { falha: { ...base, mensagem: 'O prazo para contestar esta decisão terminou.' }, recarregar: false };
    }
  }
  return { falha: traduzirErro(e), recarregar: false };
}

interface PropsCartao {
  item: Item;
  aoMudar: (aviso: string, retirar?: boolean) => void;
  recarregar: () => void;
}

function Cartao({ item, aoMudar, recarregar }: PropsCartao) {
  const [modo, setModo] = useState<{ tipo: 'confirmar'; acao: AcaoId } | { tipo: 'contestar' } | { tipo: 'interessados' } | { tipo: 'vender' } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<{ falha: Falha | null; recarregar: boolean } | null>(null);
  const [info, setInfo] = useState('');
  const [texto, setTexto] = useState('');
  const [erroTexto, setErroTexto] = useState('');
  const painel = useRef<HTMLDivElement>(null);
  const trava = useRef(false);
  const chaveIdem = useRef(crypto.randomUUID());
  const meu: ItemMeu = { estado: item.estado, atualizado_em: item.atualizado_em, pausas_abertas: item.pausas_abertas, decisao_recente: item.decisao_recente };
  const acoes = acoesPermitidas(meu, Date.now());
  const idTitulo = `m-${item.id}`;

  useEffect(() => {
    if (modo) painel.current?.focus();
  }, [modo]);

  async function chamarAcao(acao: AcaoId, extra: { comprador_id?: string; valor?: number } = {}, comprador: string | null = null) {
    if (trava.current) return;
    trava.current = true;
    setOcupado(true);
    setErro(null);
    setInfo('');
    try {
      const api = await carregarApi();
      const corpo: Record<string, unknown> = { acao, versao: item.versao };
      if (acao === 'pausar') corpo.motivo = MOTIVO_PAUSA_DONO;
      if (acao === 'vender') Object.assign(corpo, extra);
      const r = await api.chamar('POST /meus-anuncios/:id/acoes', { params: { id: item.id }, corpo });
      if (!r.ok) {
        if (r.erro.tipo !== 'cancelada') setErro(erroAcao(r.erro));
        return;
      }
      setModo(null);
      if (acao === 'corrigir') return navegar(`/anunciar/${item.id}`);
      aoMudar(acao === 'vender' && comprador ? `Anúncio marcado como vendido. ${comprador} vai receber um aviso para confirmar a compra. Você pode desfazer por 7 dias.` : (OK_ACAO[acao] ?? 'Feito.'), acao === 'remover' || acao === 'descartar');
    } finally {
      trava.current = false;
      setOcupado(false);
    }
  }

  function clicar(acao: AcaoId) {
    setErro(null);
    setInfo('');
    if (acao === 'continuar') return navegar(`/anunciar/${item.id}`);
    if (acao === 'contestar') return setModo({ tipo: 'contestar' });
    if (acao === 'vender') return setModo({ tipo: 'vender' });
    if (CONFIRMACAO[acao]) return setModo({ tipo: 'confirmar', acao });
    void chamarAcao(acao);
  }

  async function contestar() {
    if (trava.current) return;
    const t = texto.trim();
    if (t.length < 10) return setErroTexto('Explique em pelo menos 10 letras por que a decisão deve ser revista.');
    if (t.length > 1000) return setErroTexto('Use até 1.000 caracteres.');
    setErroTexto('');
    trava.current = true;
    setOcupado(true);
    setErro(null);
    try {
      const api = await carregarApi();
      const lista = await api.chamar<{ itens: { id: string; alvo_tipo: string; tipo: string; em: string; contestada: boolean }[] }>('GET /decisoes', { query: { limite: 50 } });
      if (!lista.ok) {
        if (lista.erro.tipo !== 'cancelada') setErro(erroAcao(lista.erro));
        return;
      }
      const alvo = item.decisao_recente;
      const dec = lista.dados.itens.find((d) => d.alvo_tipo === 'anuncio' && d.tipo === alvo?.tipo && alvo && new Date(d.em).getTime() === new Date(alvo.em).getTime());
      if (!dec) {
        setErro({ falha: { tipo: 'geral', mensagem: 'Não encontramos a decisão para contestar. Recarregue a lista e tente de novo.', campos: {} }, recarregar: true });
        return;
      }
      const r = await api.chamar('POST /contestacoes', { corpo: { decisao_id: dec.id, texto: t }, idempotencyKey: chaveIdem.current });
      if (!r.ok) {
        if (r.erro.tipo !== 'cancelada') setErro(erroAcao(r.erro));
        return;
      }
      setModo(null);
      setTexto('');
      setInfo('Contestação enviada. Outro moderador vai revisar e você vê o resultado aqui.');
    } finally {
      trava.current = false;
      setOcupado(false);
    }
  }

  const bloq = temPausaBloqueante(meu);
  const dataLimite = item.estado === 'vendido' ? limiteDesfazer(meu) : 0;
  const rotuloBotao = (a: AcaoId) => ROTULO_ACAO[a];

  return (
    <li className="meu" aria-labelledby={idTitulo} data-estado={item.estado}>
      <FaixaEstado estado={FAIXA[item.estado]}>{detalheFaixa(item)}</FaixaEstado>
      <div className="meu__corpo">
        <p className="meu__codigo">{item.codigo ?? 'Sem código ainda'}</p>
        <h2 className="meu__titulo" id={idTitulo}>
          {item.titulo.trim() || 'Sem título ainda'}
        </h2>
        <p className="meu__linha">
          {(item.preco_formatado !== 'A combinar' || item.estado !== 'rascunho') && <span className="etiqueta-preco">{item.preco_formatado}</span>}
          <span className="meu__data">Atualizado em {dataBr(item.atualizado_em)}</span>
        </p>
        {item.estado === 'pausado' && item.pausas_abertas.length > 0 && (
          <ul className="meu__pausas">
            {item.pausas_abertas.map((p) => (
              <li key={`${p.origem}-${p.desde}`}>{TEXTO_PAUSA[p.origem]}</li>
            ))}
          </ul>
        )}
        {item.estado === 'vendido' && acoes.includes('desfazer') && <p className="campo__ajuda">Você pode desfazer a venda até {dataBr(new Date(dataLimite).toISOString())}, se o comprador ainda não confirmou.</p>}
        {item.estado === 'vendido' && bloq && <p className="campo__ajuda">Há uma pausa da moderação ou de denúncia: o link público fica fora do ar enquanto ela existir.</p>}
      </div>

      {info && (
        <div className="meu__aviso">
          <Aviso tom="sucesso" viva>{info}</Aviso>
        </div>
      )}
      {erro?.falha && (
        <div className="meu__aviso">
          <AvisoFalha
            falha={erro.falha}
            contagem
            acoes={
              erro.recarregar ? (
                <button type="button" className="botao botao--secundario botao--compacto" onClick={recarregar}>
                  Recarregar a lista
                </button>
              ) : undefined
            }
          />
        </div>
      )}

      {modo?.tipo === 'confirmar' && (
        <div className="meu__confirma" role="group" aria-labelledby={`${idTitulo}-c`} ref={painel} tabIndex={-1}>
          <p id={`${idTitulo}-c`}>{CONFIRMACAO[modo.acao]?.pergunta}</p>
          <div className="acoes-linha">
            <Botao variante={modo.acao === 'vender' ? 'primario' : 'perigo'} carregando={ocupado} textoCarregando="Aguarde…" onClick={() => void chamarAcao(modo.acao)}>
              {CONFIRMACAO[modo.acao]?.botao}
            </Botao>
            <Botao variante="secundario" onClick={() => setModo(null)}>
              Cancelar
            </Botao>
          </div>
        </div>
      )}

      {modo?.tipo === 'vender' && (
        <div ref={painel} tabIndex={-1} className="meu__painel">
          <FormVenda anuncioId={item.id} carregando={ocupado} aoCancelar={() => setModo(null)} aoConfirmar={(extra, nome) => void chamarAcao('vender', extra, nome)} />
        </div>
      )}
      {modo?.tipo === 'interessados' && (
        <div ref={painel} tabIndex={-1} className="meu__painel">
          <ListaInteressados anuncioId={item.id} aoFechar={() => setModo(null)} />
        </div>
      )}

      {modo?.tipo === 'contestar' && (
        <div className="meu__confirma" role="group" aria-labelledby={`${idTitulo}-ct`} ref={painel} tabIndex={-1}>
          <p id={`${idTitulo}-ct`}>
            <strong>Contestar a decisão.</strong> Outro moderador revisa. Você pode contestar uma vez por decisão.
          </p>
          <AreaTexto rotulo="Por que a decisão deve ser revista?" rows={4} maxLength={1000} value={texto} onChange={(e) => setTexto(e.target.value)} erro={erroTexto} />
          <div className="acoes-linha">
            <Botao carregando={ocupado} textoCarregando="Enviando…" onClick={() => void contestar()}>
              Enviar contestação
            </Botao>
            <Botao variante="secundario" onClick={() => setModo(null)}>
              Cancelar
            </Botao>
          </div>
        </div>
      )}

      {!modo && acoes.length > 0 && (
        <div className="meu__acoes">
          {(item.estado === 'ativo' || item.estado === 'pausado' || item.estado === 'vendido') && (
            <button type="button" className="botao botao--compacto botao--secundario" aria-disabled={ocupado || undefined} onClick={() => !ocupado && setModo({ tipo: 'interessados' })}>
              Ver interessados
              <span className="so-leitor">: {item.titulo.trim() || 'anúncio sem título'}</span>
            </button>
          )}
          {acoes.map((a) => {
            if (a === 'ver' && item.codigo) {
              return (
                <Link key={a} href={`/anuncio/${item.codigo.replace('#', '')}`} className="botao botao--secundario botao--compacto">
                  {rotuloBotao(a)}
                </Link>
              );
            }
            if (a === 'ver') return null;
            const principal = a === 'continuar' || a === 'corrigir' || a === 'reativar';
            const perigo = a === 'remover' || a === 'descartar';
            return (
              <button key={a} type="button" className={`botao botao--compacto ${principal ? 'botao--primario' : perigo ? 'botao--perigo' : 'botao--secundario'}`} aria-disabled={ocupado || undefined} onClick={() => !ocupado && clicar(a)}>
                {rotuloBotao(a)}
                <span className="so-leitor">: {item.titulo.trim() || 'anúncio sem título'}</span>
              </button>
            );
          })}
        </div>
      )}
      {!modo && acoes.length === 0 && item.estado === 'removido' && <p className="meu__nota">Este anúncio foi removido e não tem mais ações.</p>}
      {!modo && item.estado === 'pausado' && bloq && <p className="meu__nota">Só a moderação pode reativar esta pausa.</p>}
    </li>
  );
}

type Estado =
  | { fase: 'carregando' }
  | { fase: 'visitante' }
  | { fase: 'erro'; falha: Falha }
  | { fase: 'pronta'; itens: Item[]; cursor: string | null; carregandoMais: boolean; falhaMais: Falha | null };

export default function MeusAnuncios() {
  const [estado, setEstado] = useState<Estado>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  const [aviso, setAviso] = useState('');
  const quieto = useRef(false);

  useEffect(() => {
    const ctl = new AbortController();
    if (!quieto.current) setEstado({ fase: 'carregando' });
    quieto.current = false;
    carregarApi()
      .then((api) => api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /meus-anuncios', { query: { limite: 20 }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setEstado({ fase: 'pronta', itens: r.dados.itens, cursor: r.dados.proximo_cursor, carregandoMais: false, falhaMais: null });
        if (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_AUTENTICADO') return setEstado({ fase: 'visitante' });
        const f = traduzirErro(r.erro);
        if (f) setEstado({ fase: 'erro', falha: f });
      })
      .catch(() => setEstado({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [n]);

  async function maisItens() {
    if (estado.fase !== 'pronta' || !estado.cursor || estado.carregandoMais) return;
    setEstado({ ...estado, carregandoMais: true, falhaMais: null });
    const api = await carregarApi();
    const r = await api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /meus-anuncios', { query: { limite: 20, cursor: estado.cursor } });
    setEstado((s) => {
      if (s.fase !== 'pronta') return s;
      if (r.ok) return { ...s, itens: [...s.itens, ...r.dados.itens], cursor: r.dados.proximo_cursor, carregandoMais: false };
      return { ...s, carregandoMais: false, falhaMais: r.erro.tipo === 'cancelada' ? null : traduzirErro(r.erro) };
    });
  }

  const recarregar = () => {
    quieto.current = true;
    setAviso('');
    setN((x) => x + 1);
  };

  const cabeca = (
    <div className="meus__topo">
      <h1>Meus anúncios</h1>
      <Link href="/anunciar" className="botao botao--primario meus__cta">
        Anunciar uma peça
      </Link>
    </div>
  );

  if (estado.fase === 'visitante') return <PedeEntrar texto="Entre para ver e cuidar dos seus anúncios." />;

  return (
    <div className="meus">
      {cabeca}
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      {estado.fase === 'carregando' && <ListaCarregando quantidade={3} />}
      {estado.fase === 'erro' && <ErroCarga falha={estado.falha} aoTentar={recarregar} />}
      {estado.fase === 'pronta' && estado.itens.length === 0 && (
        <EstadoVazio
          titulo="Você ainda não anunciou nada"
          texto="Comece pela frente e pelo verso da peça. Leva uns 5 minutos."
          acoes={
            <Link href="/anunciar" className="botao botao--primario">
              Anunciar uma peça
            </Link>
          }
        />
      )}
      {estado.fase === 'pronta' && estado.itens.length > 0 && (
        <>
          <p className="meus__resumo">
            {estado.itens.length} {estado.itens.length === 1 ? 'anúncio' : 'anúncios'}
          </p>
          <ul className="meus__lista">
            {estado.itens.map((i) => (
              <Cartao
                key={i.id}
                item={i}
                recarregar={recarregar}
                aoMudar={(msg, retirar) => {
                  setAviso(msg);
                  if (retirar) setEstado((s) => (s.fase === 'pronta' ? { ...s, itens: s.itens.filter((x) => x.id !== i.id) } : s));
                  else {
                    quieto.current = true;
                    setN((x) => x + 1);
                  }
                }}
              />
            ))}
          </ul>
          {estado.falhaMais && <AvisoFalha falha={estado.falhaMais} />}
          {estado.cursor && (
            <div className="acoes-linha">
              <Botao variante="secundario" carregando={estado.carregandoMais} textoCarregando="Carregando…" onClick={() => void maisItens()}>
                Mostrar mais anúncios
              </Botao>
            </div>
          )}
        </>
      )}
      <div className="anunciar-fixo">
        <Link href="/anunciar" className="botao botao--primario botao--cheio">
          Anunciar uma peça
        </Link>
      </div>
    </div>
  );
}
