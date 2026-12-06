import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { lerReais } from '@balcao/shared/formatos';
import type { AlertaS } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { Selecao } from '../ui/Selecao';
import { useConsulta } from '../roteador';
import { AvisoFalha, CartelaCarregando, ErroCarga, PedeEntrar, dataBr, traduzirErro, useCarga, useEnvio, type Falha } from '../conta/comum';

type Alerta = z.infer<typeof AlertaS>;
interface Situacao {
  vinculado: boolean;
  alertas: boolean;
  canal_ligado: boolean;
}
interface Lista {
  itens: Alerta[];
  maximo: number;
  whatsapp: Situacao;
}
type Filtros = Record<string, string | number>;

const TIPOS: Record<string, string> = { moeda: 'Moedas', cedula: 'Cédulas', medalha: 'Medalhas', selo: 'Selos', outro: 'Outros' };
const CATEGORIAS: Record<string, string> = { peca_avulsa: 'Peça avulsa', lote_colecao: 'Lote de coleção', lote: 'Lote (preço por peça)' };
const reais = (c: number) => `R$ ${(c / 100).toLocaleString('pt-BR', { minimumFractionDigits: c % 100 ? 2 : 0 })}`;

/** Filtros da busca (URL da página inicial) no formato do alerta: preço em centavos e anos como número. */
export function filtrosDaUrl(p: URLSearchParams): Filtros {
  const f: Filtros = {};
  for (const k of ['q', 'tipo', 'pais', 'material', 'conservacao', 'uf', 'categoria']) {
    const v = p.get(k)?.trim();
    if (v) f[k] = v;
  }
  for (const k of ['preco_min', 'preco_max']) {
    const c = lerReais(p.get(k) ?? '');
    if (c !== null) f[k] = c;
  }
  for (const k of ['ano_min', 'ano_max']) {
    const v = p.get(k)?.trim();
    if (v && /^\d{1,4}$/.test(v)) f[k] = Number(v);
  }
  return f;
}

/** O alerta de volta como busca da página inicial ("Ver peças agora"). */
function hrefBusca(f: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    if (v === null || v === undefined || v === '') continue;
    p.set(k, k.startsWith('preco_') && typeof v === 'number' ? String(v / 100).replace('.', ',') : String(v));
  }
  return `/?${p}`;
}

/** Resumo legível dos filtros que ainda não foram salvos (o salvo vem pronto do servidor). */
function resumir(f: Filtros): string {
  const partes: string[] = [];
  if (f.q) partes.push(`“${f.q}”`);
  if (f.tipo) partes.push(TIPOS[String(f.tipo)] ?? String(f.tipo));
  if (f.categoria) partes.push(CATEGORIAS[String(f.categoria)] ?? String(f.categoria));
  if (f.ano_min && f.ano_max) partes.push(`de ${f.ano_min} a ${f.ano_max}`);
  else if (f.ano_min) partes.push(`de ${f.ano_min} em diante`);
  else if (f.ano_max) partes.push(`até ${f.ano_max}`);
  if (f.material) partes.push(String(f.material));
  if (f.conservacao) partes.push(String(f.conservacao));
  if (f.pais) partes.push(String(f.pais));
  if (f.uf) partes.push(`vendedor em ${f.uf}`);
  if (typeof f.preco_min === 'number' && typeof f.preco_max === 'number') partes.push(`${reais(f.preco_min)} a ${reais(f.preco_max)}`);
  else if (typeof f.preco_min === 'number') partes.push(`a partir de ${reais(f.preco_min)}`);
  else if (typeof f.preco_max === 'number') partes.push(`até ${reais(f.preco_max)}`);
  return partes.join(' · ');
}

function NovoAlerta({ inicial, whatsapp, cheio, aoCriar }: { inicial: Filtros; whatsapp: Situacao; cheio: boolean; aoCriar: (a: Alerta) => void }) {
  const [q, setQ] = useState(String(inicial.q ?? ''));
  const [tipo, setTipo] = useState(String(inicial.tipo ?? ''));
  const [site, setSite] = useState(true);
  const podeWhats = whatsapp.vinculado && whatsapp.alertas && whatsapp.canal_ligado;
  const [whats, setWhats] = useState(podeWhats);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [erroCampo, setErroCampo] = useState('');
  const { enviando, executar } = useEnvio();
  const outros: Filtros = { ...inicial };
  delete outros.q;
  delete outros.tipo;
  const extra = resumir(outros);

  async function criar(e: FormEvent) {
    e.preventDefault();
    setFalha(null);
    setErroCampo('');
    const filtros: Filtros = { ...outros };
    const t = q.replace(/\s+/g, ' ').trim();
    if (t) filtros.q = t;
    if (tipo) filtros.tipo = tipo;
    if (t && t.length < 2) return setErroCampo('Use ao menos 2 letras.');
    if (Object.keys(filtros).length === 0) return setErroCampo('Diga o que você procura ou escolha um tipo.');
    const canais = [...(site ? ['site'] : []), ...(whats && podeWhats ? ['whatsapp'] : [])];
    if (canais.length === 0) return setFalha({ tipo: 'geral', mensagem: 'Escolha onde quer receber o aviso: no site, no WhatsApp ou nos dois.', campos: {} });
    const r = await executar((api) => api.chamar<Alerta>('POST /alertas', { corpo: { filtros, canais } }));
    if (!r) return;
    if (r.ok) {
      setQ('');
      setTipo('');
      return aoCriar(r.dados);
    }
    if (r.erro.tipo === 'api' && r.erro.codigo === 'LIMITE_ATINGIDO') return setFalha({ tipo: 'geral', mensagem: 'Você chegou ao máximo de alertas. Apague algum para criar outro.', campos: {} });
    setFalha(traduzirErro(r.erro));
  }

  return (
    <form className="radar-novo" onSubmit={criar} noValidate>
      <h2 className="radar-novo__titulo">Novo alerta</h2>
      <div className="radar-novo__campos">
        <Campo rotulo="O que você procura?" name="q" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} autoComplete="off" placeholder="Ex.: 960 réis 1868" erro={erroCampo} />
        <Selecao rotulo="Tipo" name="tipo" value={tipo} onChange={(e) => setTipo(e.target.value)}>
          <option value="">Qualquer tipo</option>
          {Object.entries(TIPOS).map(([v, r]) => (
            <option key={v} value={v}>
              {r}
            </option>
          ))}
        </Selecao>
      </div>
      {extra && (
        <p className="radar-novo__extra">
          Também vale: <strong>{extra}</strong>
        </p>
      )}
      <fieldset className="radar-novo__canais">
        <legend>Onde avisar</legend>
        <label className="radar-canal">
          <input type="checkbox" checked={site} onChange={(e) => setSite(e.target.checked)} />
          <Icone nome="sino" tamanho={20} />
          <span>No sino do site</span>
        </label>
        <label className="radar-canal" data-desligado={!podeWhats || undefined}>
          <input type="checkbox" checked={whats && podeWhats} disabled={!podeWhats} onChange={(e) => setWhats(e.target.checked)} aria-describedby="radar-whats-dica" />
          <Icone nome="conversa" tamanho={20} />
          <span>No WhatsApp</span>
        </label>
        {!podeWhats && (
          <p id="radar-whats-dica" className="radar-novo__dica">
            {!whatsapp.canal_ligado ? (
              'O aviso pelo WhatsApp ainda não está funcionando. Por enquanto, os avisos chegam no sino.'
            ) : !whatsapp.vinculado ? (
              <>
                Para receber no WhatsApp, <Link href="/conta#whatsapp">ligue o seu WhatsApp na sua conta</Link>.
              </>
            ) : (
              'Para receber no WhatsApp, mande 1 ao robô, faça uma busca e responda SIM uma vez.'
            )}
          </p>
        )}
      </fieldset>
      <AvisoFalha falha={falha} />
      <Botao type="submit" carregando={enviando} textoCarregando="Criando…" motivoDesabilitado={cheio ? 'Você chegou ao máximo de alertas.' : undefined}>
        <Icone nome="radar" tamanho={20} />
        Criar alerta
      </Botao>
    </form>
  );
}

/** Radar: alertas da pessoa. Peça nova que combina com o alerta vira aviso no sino e, se ela quiser, mensagem no WhatsApp (até 5 por dia). */
export default function Alertas() {
  const { estado, recarregar, definir } = useCarga<Lista>('GET /alertas');
  const consulta = useConsulta();
  const [inicial] = useState(() => filtrosDaUrl(new URLSearchParams(consulta)));
  const [aviso, setAviso] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();

  if (estado.fase === 'carregando') return <CartelaCarregando texto="Carregando os seus alertas…" />;
  if (estado.fase === 'visitante') return <PedeEntrar texto="Entre para criar alertas: avisamos quando aparecer a peça que você procura." />;
  if (estado.fase === 'erro') {
    return (
      <div className="pagina-conta">
        <h1>Radar</h1>
        <ErroCarga falha={estado.falha} aoTentar={recarregar} />
      </div>
    );
  }
  const d = estado.dados;

  async function apagar(a: Alerta) {
    setAviso('');
    setFalha(null);
    const r = await executar((api) => api.chamar('DELETE /alertas/:id', { params: { id: a.id } }));
    if (!r) return;
    if (r.ok || (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_ENCONTRADO')) {
      definir({ ...d, itens: d.itens.filter((x) => x.id !== a.id) });
      return setAviso(`Alerta apagado: ${a.resumo}.`);
    }
    setFalha(traduzirErro(r.erro));
  }

  return (
    <section className="pagina-conta radar" aria-labelledby="radar-titulo">
      <header className="radar__topo">
        <span className="radar__icone" aria-hidden="true">
          <Icone nome="radar" tamanho={34} />
        </span>
        <div>
          <h1 id="radar-titulo">Radar</h1>
          <p>Avisamos quando alguém anunciar a peça que você procura: no sino do site e, se quiser, no WhatsApp.</p>
        </div>
      </header>
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      <AvisoFalha falha={falha} />
      <NovoAlerta
        inicial={inicial}
        whatsapp={d.whatsapp}
        cheio={d.itens.length >= d.maximo}
        aoCriar={(a) => {
          definir({ ...d, itens: [a, ...d.itens] });
          setFalha(null);
          setAviso(`Alerta criado: ${a.resumo}. Avisamos quando aparecer.`);
        }}
      />
      <h2 className="radar__subtitulo">
        Seus alertas{' '}
        <span className="radar__conta">
          {d.itens.length} de {d.maximo}
        </span>
      </h2>
      {d.itens.length === 0 ? (
        <EstadoVazio titulo="Nenhum alerta ainda" texto="Faça uma busca na página inicial e toque em “Avisar quando aparecer”, ou crie um alerta aqui em cima." nivel={2} />
      ) : (
        <ul className="radar-lista">
          {d.itens.map((a) => (
            <li key={a.id} className="radar-item">
              <div className="radar-item__corpo">
                <p className="radar-item__resumo">{a.resumo}</p>
                <p className="radar-item__meta">
                  {a.canais.includes('site') && (
                    <span className="radar-item__canal">
                      <Icone nome="sino" tamanho={16} /> Sino
                    </span>
                  )}
                  {a.canais.includes('whatsapp') && (
                    <span className="radar-item__canal">
                      <Icone nome="conversa" tamanho={16} /> WhatsApp
                    </span>
                  )}
                  <span>Criado em {dataBr(a.criado_em)}</span>
                </p>
              </div>
              <div className="radar-item__acoes">
                <Link href={hrefBusca(a.filtros)} className="botao botao--secundario botao--compacto">
                  Ver peças
                </Link>
                <button type="button" className="botao botao--secundario botao--compacto" disabled={enviando} onClick={() => void apagar(a)} aria-label={`Apagar o alerta: ${a.resumo}`}>
                  Apagar
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="radar__rodape">
        {d.whatsapp.vinculado ? 'Seu WhatsApp está ligado à conta.' : 'Seu WhatsApp ainda não está ligado à conta.'} <Link href="/conta#whatsapp">Ver na sua conta</Link>
      </p>
    </section>
  );
}
