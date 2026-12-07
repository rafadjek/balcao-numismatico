import { useEffect, useState } from 'react';
import { formatarReais } from '@balcao/shared/formatos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { AvisoFalha, dataHoraBr, traduzirErro, useCarga, useEnvio, type Falha } from '../conta/comum';
import { ModalReautenticar } from '../conta/Reautenticar';
import { ehNaoEncontrado, useCargaPublica } from '../anuncios/dados';

interface Painel {
  configurado: boolean;
  pagina_url: string | null;
  ligado: boolean;
  estado: 'desligado' | 'ok' | 'degradado';
  erro_codigo: string | null;
  ultima_checagem: string | null;
  versao: number;
  fila: { publicar: number; publicados: number; retirar: number; retirar_com_falha: number; descartados_7d: number; publicados_24h: number };
  consentimentos: number;
  vitrine: { semana: string; estado: 'publicar' | 'publicado' | 'retirado' | 'falhou'; itens: number; publicado_em: string | null; erro_codigo: string | null } | null;
  comentarios: { erro_codigo: string | null; ok_em: string | null; respondidos_7d: number } | null;
  verificacao?: { ok: boolean; codigo: string | null; pagina_nome: string | null };
}

const ERROS: Record<string, string> = {
  AGUARDANDO_CREDENCIAL: 'Falta conferir a página: toque em “Verificar a página” (precisa da página e do token cadastrados no servidor).',
  SEM_CREDENCIAL: 'A página e o token ainda não foram cadastrados no servidor.',
  PAGINA_ERRADA: 'O token é de outra página ou de um perfil pessoal. Gere o token da página do Balcão.',
  TOKEN_EXPIRADO: 'O token venceu ou foi revogado. Gere um token novo da página.',
  SEM_PERMISSAO: 'O token não tem permissão para publicar na página.',
  LIMITE_META: 'A Meta limitou as publicações por um tempo. O robô tenta de novo sozinho.',
  META_INDISPONIVEL: 'O Facebook não respondeu. O robô tenta de novo sozinho.',
  META_RECUSOU: 'O Facebook recusou uma publicação.',
  REDE: 'Falha de conexão com o Facebook. O robô tenta de novo sozinho.',
  FALHA: 'Uma publicação falhou. O robô tenta de novo sozinho.',
  CHECAGEM_FALHOU: 'A conferência da página falhou. O site tenta de novo em 15 minutos.'
};

function textoVitrine(v: Painel['vitrine']): string {
  if (!v) return 'ainda não saiu (sai aos domingos, das 10h às 21h, com 3 peças ou mais)';
  const semana = v.semana.split('-').reverse().join('/');
  if (v.estado === 'publicado') return `semana de ${semana}: ${v.itens} peças${v.publicado_em ? `, publicada em ${dataHoraBr(v.publicado_em)}` : ''}`;
  if (v.estado === 'publicar') return `semana de ${semana}: na fila`;
  if (v.estado === 'retirado') return `semana de ${semana}: retirada`;
  return `semana de ${semana}: falhou${v.erro_codigo ? ` (${v.erro_codigo})` : ''}`;
}

/** Página do Facebook (M4): estado, fila e verificação da página (senha confirmada). Ligar e desligar fica em Canais. */
export function AdminFacebook() {
  const { estado, recarregar, definir } = useCarga<Painel>('GET /admin/facebook');
  const [pedido, setPedido] = useState(false);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [aviso, setAviso] = useState<{ tom: 'sucesso' | 'erro'; texto: string } | null>(null);
  const { enviando, executar } = useEnvio();

  if (estado.fase === 'carregando') return <p role="status">Carregando o Facebook…</p>;
  if (estado.fase !== 'ok')
    return (
      <p>
        Não deu para carregar o painel do Facebook.{' '}
        <button type="button" className="botao-texto" onClick={recarregar}>
          Tentar de novo
        </button>
      </p>
    );
  const p = estado.dados;

  async function verificar() {
    setPedido(false);
    setFalha(null);
    setAviso(null);
    const r = await executar((api) => api.chamar<Painel>('POST /admin/facebook/verificar', { corpo: {} }));
    if (!r) return;
    if (!r.ok) return setFalha(traduzirErro(r.erro));
    definir(r.dados);
    const v = r.dados.verificacao;
    if (v?.ok) setAviso({ tom: 'sucesso', texto: `Página conferida${v.pagina_nome ? `: ${v.pagina_nome}` : ''}. Já dá para ligar o Facebook em Canais.` });
    else setAviso({ tom: 'erro', texto: ERROS[v?.codigo ?? 'FALHA'] ?? 'A verificação não passou.' });
  }

  const pronto = p.ligado && p.estado === 'ok';
  // Recém-ligado: o site confere a página no próximo minuto (não é problema).
  const conferindo = p.ligado && p.erro_codigo === 'SEM_CHECAGEM';
  const situacao = !p.configurado
    ? 'A página e o token ainda não foram cadastrados no servidor. Nada é publicado.'
    : pronto
      ? 'Ligado. Anúncios publicados de quem autorizou vão para a página; vendidos e removidos saem sozinhos.'
      : conferindo
        ? 'Ligado. O site está conferindo a página (leva até um minuto); toque em Atualizar.'
        : p.ligado
        ? 'Ligado, mas pausado por um problema (veja abaixo). O site continua normal.'
        : 'Desligado. Nada é publicado. Depois de verificar a página, ligue em Canais.';
  return (
    <div className="whats-admin">
      {aviso && (
        <Aviso tom={aviso.tom} viva>
          {aviso.texto}
        </Aviso>
      )}
      <AvisoFalha falha={falha} />
      <p className="whats-admin__estado" data-ok={pronto || undefined}>
        <Icone nome={pronto ? 'escudoCerto' : 'relogio'} tamanho={22} />
        <span>
          {situacao}
          {p.ultima_checagem && <span className="adm-nota"> Última checagem: {dataHoraBr(p.ultima_checagem)}.</span>}
        </span>
      </p>
      {p.erro_codigo && !conferindo && <p className="adm-nota adm-nota--alerta">{ERROS[p.erro_codigo] ?? `Último erro: ${p.erro_codigo}.`}</p>}
      <dl className="adm-canal__dados whats-admin__dados">
        <div>
          <dt>Na página agora</dt>
          <dd>{p.fila.publicados}</dd>
        </div>
        <div>
          <dt>Publicados em 24 horas</dt>
          <dd>{p.fila.publicados_24h}</dd>
        </div>
        <div>
          <dt>Esperando publicar</dt>
          <dd>{p.fila.publicar}</dd>
        </div>
        <div>
          <dt>Esperando retirar</dt>
          <dd>
            {p.fila.retirar}
            {p.fila.retirar_com_falha > 0 && <strong className="adm-alerta"> ({p.fila.retirar_com_falha} com falha repetida)</strong>}
          </dd>
        </div>
        <div>
          <dt>Descartados em 7 dias (48 h sem sair)</dt>
          <dd>{p.fila.descartados_7d}</dd>
        </div>
        <div>
          <dt>Vendedores que autorizaram</dt>
          <dd>{p.consentimentos}</dd>
        </div>
        <div>
          <dt>Vitrine de domingo</dt>
          <dd>{textoVitrine(p.vitrine)}</dd>
        </div>
        <div>
          <dt>Respostas a comentários (7 dias)</dt>
          <dd>
            {p.comentarios ? p.comentarios.respondidos_7d : 0}
            {p.comentarios?.erro_codigo && <strong className="adm-alerta"> ({p.comentarios.erro_codigo === 'SEM_PERMISSAO' ? 'o token não pode ler comentários: gere um token novo com as permissões de comentários e mensagens' : `último erro: ${p.comentarios.erro_codigo}`})</strong>}
          </dd>
        </div>
      </dl>
      <div className="acoes-linha">
        <Botao variante="secundario" carregando={enviando} textoCarregando="Verificando…" onClick={() => setPedido(true)} {...(p.configurado ? {} : { motivoDesabilitado: "Cadastre a página e o token no servidor primeiro." })}>
          Verificar a página
        </Botao>
        {p.pagina_url && (
          <a href={p.pagina_url} className="botao botao--secundario" target="_blank" rel="noopener noreferrer">
            <Icone nome="externo" tamanho={20} />
            Abrir a página
          </a>
        )}
        <button type="button" className="botao botao--secundario" onClick={recarregar}>
          Atualizar
        </button>
      </div>
      <p className="adm-nota">
        Só entram anúncios publicados de vendedores que autorizaram na Conta, no máximo 10 por hora. O post leva todas as fotos, título, preço, UF e link; nunca telefone ou e-mail. Aos domingos sai a vitrine da semana (até 10 destaques). Quem comentar pedindo informação (“quero”, “valor?”, “ainda tem?”) recebe o link.
      </p>
      {pedido && (
        <ModalReautenticar
          titulo="Verificar a página do Facebook?"
          texto="O site confere se o token cadastrado é da página do Balcão (e não de outra página ou de um perfil pessoal). Fica no registro de auditoria. Digite a sua senha para continuar."
          botao="Verificar"
          aoConcluir={verificar}
          aoFechar={() => setPedido(false)}
        />
      )}
    </div>
  );
}

interface ItemCatalogo {
  codigo: string;
  titulo: string;
  preco_centavos: number | null;
  preco_formatado: string;
  replica: boolean;
  uf: string;
}

/** Texto pronto para colar no grupo do Facebook ou do WhatsApp: título, preço, UF e link de cada peça nova. */
export function textoDoCatalogo(itens: ItemCatalogo[], site: string, hoje: Date): string {
  const data = hoje.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' });
  const mostrar = itens.slice(0, 25);
  const linhas = mostrar.map((i) => {
    const preco = i.preco_centavos !== null ? formatarReais(i.preco_centavos) : i.preco_formatado;
    return `• ${i.titulo} (${preco}, ${i.uf}${i.replica ? ', réplica' : ''})\n${site}/anuncio/${i.codigo.replace(/^#/, '')}`;
  });
  const resto = itens.length - mostrar.length;
  return [
    `Catálogo do dia do Balcão Numismático (${data})`,
    `${itens.length === 1 ? '1 peça nova' : `${itens.length} peças novas`} nas últimas 24 horas:`,
    '',
    linhas.join('\n\n'),
    ...(resto > 0 ? ['', `E mais ${resto}.`] : []),
    '',
    `Todas com fotos: ${site}/catalogo`,
    'Negociação direta entre colecionadores. O Balcão não recebe pagamento nem garante a negociação.'
  ].join('\n');
}

/** Catálogo do dia no admin (M4): o texto pronto para o Rafael colar no grupo, com botão de copiar. */
export function AdminCatalogo() {
  const { estado, recarregar } = useCargaPublica<{ gerado_em: string; itens: ItemCatalogo[] }>('catalogo-admin', (api, sinal) => api.chamar('GET /catalogos/hoje', { sinal }));
  const [copiado, setCopiado] = useState(false);
  useEffect(() => {
    if (!copiado) return;
    const t = setTimeout(() => setCopiado(false), 2500);
    return () => clearTimeout(t);
  }, [copiado]);

  if (estado.fase === 'carregando') return <p role="status">Montando o catálogo…</p>;
  if (estado.fase !== 'ok') {
    const vazio = estado.fase === 'erro' && ehNaoEncontrado(estado.erro);
    return vazio ? (
      <p>Nenhuma peça nova nas últimas 24 horas. Sem novidade, não há catálogo (nem mensagem no WhatsApp).</p>
    ) : (
      <p>
        Não deu para montar o catálogo agora.{' '}
        <button type="button" className="botao-texto" onClick={recarregar}>
          Tentar de novo
        </button>
      </p>
    );
  }
  const texto = textoDoCatalogo(estado.dados.itens, location.origin, new Date());
  async function copiar() {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
    } catch {
      /* sem permissão: o texto continua selecionável na caixa */
    }
  }
  return (
    <div className="catalogo-admin">
      <p>
        {estado.dados.itens.length === 1 ? '1 peça nova' : `${estado.dados.itens.length} peças novas`} nas últimas 24 horas. Copie o texto e cole no grupo. Quem pediu pelo robô recebe o
        link pelo WhatsApp a partir das 19h.
      </p>
      <label className="campo">
        <span className="campo__rotulo">Texto para colar no grupo</span>
        <textarea className="campo__entrada catalogo-admin__texto" readOnly value={texto} rows={12} onFocus={(e) => e.currentTarget.select()} />
      </label>
      <div className="acoes-linha">
        <Botao onClick={() => void copiar()}>Copiar o texto</Botao>
        <Link href="/catalogo" className="botao botao--secundario">
          Ver o catálogo com fotos
        </Link>
        {copiado && (
          <span role="status" className="catalogo__copiado">
            Copiado
          </span>
        )}
      </div>
    </div>
  );
}
