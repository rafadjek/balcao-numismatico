import { useEffect, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import type { DadoPessoaAdmin, ListaPessoasAdmin, PessoaAdmin } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { Selecao } from '../ui/Selecao';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { AvisoFalha, ErroCarga, PedeEntrar, carregarApi, dataBr, traduzirErro, useEnvio, useSessao, type Falha } from '../conta/comum';
import { ModalReautenticar } from '../conta/Reautenticar';
import { PainelSancao } from '../moderacao/Sancao';
import { ROTULO_MOTIVO } from '../moderacao/regras';

type Pessoa = z.infer<typeof PessoaAdmin>;
type Lista = z.infer<typeof ListaPessoasAdmin>;
type Dado = z.infer<typeof DadoPessoaAdmin>;
type Filtro = 'todas' | 'ativa' | 'suspensa' | 'banida';

const FILTROS: [Filtro, string][] = [
  ['todas', 'Todas'],
  ['ativa', 'Ativas'],
  ['suspensa', 'Suspensas'],
  ['banida', 'Banidas'],
];
const ESTADO: Record<Pessoa['estado'], string> = {
  ativa: 'Ativa',
  suspensa: 'Suspensa',
  banida: 'Banida',
  carencia: 'Pediu exclusão',
};
/** Motivos prontos: o registro guarda o motivo, e o admin não precisa digitar a cada consulta. */
const MOTIVOS_DADO = ['Conferir cadastro suspeito', 'Investigar denúncia ou golpe', 'Responder a um pedido da própria pessoa', 'Avisar sobre suspensão ou banimento'];
const plural = (n: number, um: string, varios: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`;
const ehReauth = (codigo: string | undefined) => typeof codigo === 'string' && codigo.startsWith('REAUTENTICACAO');

/** Um dado pessoal por vez (e-mail ou telefone): motivo escolhido, senha confirmada, registro na auditoria. */
function VerDado({ pessoa, dado }: { pessoa: Pessoa; dado: Dado['dado'] }) {
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState(MOTIVOS_DADO[0] as string);
  const [valor, setValor] = useState<Dado | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [pedeSenha, setPedeSenha] = useState(false);
  const { enviando, executar } = useEnvio();
  const nomeDado = dado === 'email' ? 'e-mail' : 'telefone';

  async function pedir() {
    setFalha(null);
    const r = await executar((api) =>
      api.chamar<Dado>('POST /admin/contas/:id/dado', {
        params: { id: pessoa.id },
        corpo: { dado, motivo },
      }),
    );
    if (!r) return;
    if (r.ok) {
      setValor(r.dados);
      return;
    }
    if (r.erro.tipo === 'cancelada') return;
    if (r.erro.tipo === 'api' && ehReauth(r.erro.codigo)) {
      setPedeSenha(true);
      return;
    }
    // o limite do dia e "não cadastrou" vêm com a frase certa do servidor
    if (r.erro.tipo === 'api' && (r.erro.codigo === 'LIMITE_ATINGIDO' || r.erro.codigo === 'NAO_ENCONTRADO')) {
      setFalha({
        tipo: 'geral',
        codigo: r.erro.codigo,
        mensagem: r.erro.mensagem,
        campos: {},
      });
      return;
    }
    setFalha(traduzirErro(r.erro));
  }

  if (valor) {
    return (
      <p className="pessoa__dado" aria-live="polite">
        <Icone nome={dado === 'email' ? 'envelope' : 'telefone'} tamanho={16} />
        <span className="pessoa__dado-valor">{valor.valor}</span>
        <span className="pessoa__dado-nota">Registrado na auditoria. Restam {valor.restantes_hoje} consultas hoje.</span>
      </p>
    );
  }
  if (!aberto) {
    return (
      <button type="button" className="botao botao--secundario botao--compacto" onClick={() => setAberto(true)} aria-label={`Ver ${nomeDado} de ${pessoa.nome}`}>
        Ver {nomeDado}
      </button>
    );
  }
  // A janela da senha fica FORA do formulário do motivo: formulário dentro de formulário não existe no HTML.
  return (
    <>
      <form
        className="pessoa__pedido"
        noValidate
        aria-label={`Ver o ${nomeDado} de ${pessoa.nome}`}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void pedir();
        }}
      >
        <Selecao rotulo={`Por que você precisa do ${nomeDado}?`} value={motivo} onChange={(e) => setMotivo(e.target.value)} ajuda="Fica registrado. Dado pessoal só para moderar e evitar golpes.">
          {MOTIVOS_DADO.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </Selecao>
        <AvisoFalha falha={falha} />
        <div className="acoes-linha">
          <Botao type="submit" variante="secundario" carregando={enviando} textoCarregando="Buscando…">
            Mostrar o {nomeDado}
          </Botao>
          <button type="button" className="botao-texto" onClick={() => setAberto(false)}>
            Cancelar
          </button>
        </div>
      </form>
      {pedeSenha && (
        <ModalReautenticar
          titulo={`Ver o ${nomeDado} de ${pessoa.nome}?`}
          texto="Dado pessoal: digite a sua senha para confirmar que é você. A confirmação vale por 10 minutos."
          botao="Confirmar e mostrar"
          aoConcluir={() => {
            setPedeSenha(false);
            void pedir();
          }}
          aoFechar={() => setPedeSenha(false)}
        />
      )}
    </>
  );
}

function Linha({ p, euId }: { p: Pessoa; euId: string }) {
  const eu = p.id === euId;
  const lugar = [p.cidade, p.uf].filter(Boolean).join(' – ');
  const canais = [p.whatsapp ? 'WhatsApp ligado' : null, p.facebook ? 'autorizou o Facebook' : null].filter(Boolean).join(', ') || 'nenhum';
  return (
    <li className="pessoa" data-estado={p.estado}>
      <div className="pessoa__quem">
        <p className="pessoa__nome">
          {p.nome}
          {eu && <span className="pessoa__voce"> (você)</span>}
        </p>
        <p className="pessoa__selos">
          <span className={`mod-chip${p.estado === 'ativa' ? '' : ' mod-chip--grave'}`}>{ESTADO[p.estado]}</span>
          {p.papeis.includes('admin') && <span className="mod-chip">Admin</span>}
          {p.papeis.includes('moderador') && <span className="mod-chip">Moderação</span>}
          {!p.email_confirmado && <span className="mod-chip mod-chip--grave">E-mail não confirmado</span>}
          {p.denuncias_abertas > 0 && (
            <span className="mod-chip mod-chip--grave">
              <Icone nome="alerta" tamanho={14} />
              {plural(p.denuncias_abertas, 'denúncia aberta', 'denúncias abertas')}
            </span>
          )}
        </p>
        <p className="pessoa__onde">
          {lugar} · desde {dataBr(p.criada_em)}
          {p.ultimo_acesso ? ` · último acesso ${dataBr(p.ultimo_acesso)}` : ''}
        </p>
      </div>
      <dl className="pessoa__dados">
        <div>
          <dt>Anúncios</dt>
          <dd>
            {p.anuncios_ativos} no ar, {p.anuncios_total} no total
          </dd>
        </div>
        <div>
          <dt>Vendas</dt>
          <dd>{plural(p.vendas_confirmadas, 'confirmada', 'confirmadas')}</dd>
        </div>
        <div>
          <dt>Denúncias</dt>
          <dd>
            {p.denuncias_abertas} abertas, {p.denuncias_procedentes} procedentes
          </dd>
        </div>
        <div>
          <dt>Canais</dt>
          <dd>{canais}</dd>
        </div>
        {p.sancao && (
          <div>
            <dt>Sanção</dt>
            <dd>
              {p.sancao.tipo === 'banimento' ? 'Banida, sem prazo' : `Suspensa até ${dataBr(p.sancao.fim ?? '')}`} · {ROTULO_MOTIVO[p.sancao.motivo] ?? p.sancao.motivo}
            </dd>
          </div>
        )}
      </dl>
      <div className="pessoa__acoes">
        {p.anuncios_ativos > 0 && (
          <Link href={`/perfil/${p.id}`} className="botao botao--secundario botao--compacto">
            Ver anúncios
          </Link>
        )}
        {p.tem_email && <VerDado pessoa={p} dado="email" />}
        {p.tem_telefone && <VerDado pessoa={p} dado="telefone" />}
        {!eu && (p.estado === 'ativa' || p.estado === 'suspensa') && !p.sancao && <PainelSancao contaId={p.id} nome={p.nome} ehAdmin />}
        {p.sancao && (
          <Link href="/moderacao?aba=sancoes" className="botao botao--secundario botao--compacto">
            Encerrar a sanção…
          </Link>
        )}
      </div>
    </li>
  );
}

type Carga = { fase: 'carregando' } | { fase: 'erro'; falha: Falha } | { fase: 'ok'; dados: Lista };

function Lista({ euId }: { euId: string }) {
  const [filtro, setFiltro] = useState<Filtro>('todas');
  const [busca, setBusca] = useState('');
  const [buscaFeita, setBuscaFeita] = useState('');
  const [carga, setCarga] = useState<Carga>({ fase: 'carregando' });
  const [n, setN] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setCarga({ fase: 'carregando' });
    const query = {
      limite: 100,
      ...(filtro !== 'todas' ? { estado: filtro } : {}),
      ...(buscaFeita ? { busca: buscaFeita } : {}),
    };
    carregarApi()
      .then((api) => api.chamar<Lista>('GET /admin/contas', { query, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setCarga({ fase: 'ok', dados: r.dados });
        const f = traduzirErro(r.erro);
        if (f) setCarga({ fase: 'erro', falha: f });
      })
      .catch(() =>
        setCarga({
          fase: 'erro',
          falha: {
            tipo: 'servidor',
            mensagem: 'Não deu para carregar a lista de pessoas. Tente de novo.',
            campos: {},
          },
        }),
      );
    return () => ctl.abort();
  }, [filtro, buscaFeita, n]);

  const t = carga.fase === 'ok' ? carga.dados.totais : null;
  return (
    <>
      {t && (
        <p className="pessoas__resumo">
          {plural(t.ativa, 'conta ativa', 'contas ativas')}, {plural(t.suspensa, 'suspensa', 'suspensas')} e {plural(t.banida, 'banida', 'banidas')}.{' '}
          {plural(t.novas_7d, 'cadastro novo', 'cadastros novos')} nos últimos 7 dias.
        </p>
      )}
      <div className="pessoas__ferramentas">
        <form
          className="pessoas__busca"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            const b = busca.trim();
            setBuscaFeita(b.length >= 2 ? b : '');
          }}
        >
          <Campo rotulo="Procurar por nome ou cidade" ajuda="Pelo menos 2 letras." type="search" value={busca} maxLength={60} onChange={(e) => setBusca(e.target.value)} enterKeyHint="search" />
          <Botao type="submit" variante="secundario">
            Procurar
          </Botao>
        </form>
        <div className="mod-filtro" role="group" aria-label="Filtrar pela situação da conta">
          {FILTROS.map(([id, rotulo]) => (
            <button key={id} type="button" className="mod-filtro__botao" aria-pressed={filtro === id} onClick={() => setFiltro(id)}>
              {rotulo}
            </button>
          ))}
        </div>
      </div>
      {buscaFeita && (
        <p className="mod-mudo">
          Resultado para “{buscaFeita}”.{' '}
          <button
            type="button"
            className="botao-texto"
            onClick={() => {
              setBusca('');
              setBuscaFeita('');
            }}
          >
            Limpar a busca
          </button>
        </p>
      )}
      {carga.fase === 'carregando' && (
        <div role="status" className="mod-esqueleto">
          <span className="so-leitor">Carregando as pessoas…</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="mod-esqueleto__item" aria-hidden="true" />
          ))}
        </div>
      )}
      {carga.fase === 'erro' && <ErroCarga falha={carga.falha} aoTentar={() => setN((x) => x + 1)} />}
      {carga.fase === 'ok' && carga.dados.itens.length === 0 && (
        <EstadoVazio
          nivel={2}
          titulo={buscaFeita ? 'Ninguém com esse nome ou cidade' : 'Nenhuma conta nesta situação'}
          texto={buscaFeita ? 'Confira a grafia ou procure por um pedaço do nome.' : 'Troque o filtro para ver as outras contas.'}
        />
      )}
      {carga.fase === 'ok' && carga.dados.itens.length > 0 && (
        <>
          <ul className="pessoas__lista">
            {carga.dados.itens.map((p) => (
              <Linha key={`${p.id}-${p.versao}`} p={p} euId={euId} />
            ))}
          </ul>
          {carga.dados.itens.length === 100 && <p className="mod-mudo">Mostrando as 100 contas mais recentes. Use a busca para achar uma pessoa mais antiga.</p>}
        </>
      )}
    </>
  );
}

export default function Pessoas() {
  const { estado, recarregar } = useSessao();
  if (estado.fase === 'carregando')
    return (
      <p className="carregando__texto" role="status">
        Carregando…
      </p>
    );
  if (estado.fase === 'erro') return <ErroCarga falha={estado.falha} aoTentar={recarregar} />;
  if (estado.sessao.visitante) return <PedeEntrar texto="Entre com a sua conta de administração para continuar." />;
  if (!estado.sessao.papeis.includes('admin')) {
    return (
      <div className="simples">
        <h1>Página não encontrada</h1>
        <p>Esta página não existe ou não está disponível.</p>
      </div>
    );
  }
  return (
    <div className="pagina-conta pessoas">
      <div className="adm-topo">
        <h1>Pessoas cadastradas</h1>
        <div className="acoes-linha">
          <Link href="/admin" className="botao botao--secundario botao--compacto">
            Voltar à administração
          </Link>
        </div>
      </div>
      <Aviso tom="info">
        O e-mail e o telefone ficam escondidos: cada consulta pede um motivo e a sua senha, e fica registrada. Para remover alguém, use “Sancionar a conta”: suspender tem prazo; banir tira a conta e
        os anúncios do ar. A pessoa vê o motivo e pode contestar.
      </Aviso>
      <Lista euId={estado.sessao.conta.id} />
    </div>
  );
}
