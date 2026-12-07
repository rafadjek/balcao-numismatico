import { Fragment, type ReactNode } from 'react';
import { Link } from '../ui/Link';

/**
 * Página de leitura (Termos, Política, Regras, Como funciona). O texto chega no formato simples dos textos legais:
 * blocos separados por linha em branco; "## " abre seção; linhas "- " formam lista; o resto é parágrafo.
 * Tudo é mostrado como texto (nunca HTML); só e-mails e os vídeos do próprio site viram link.
 */
type Bloco = { tipo: 'p'; texto: string } | { tipo: 'lista'; itens: string[] };
interface Secao {
  titulo: string | null;
  id: string | null;
  blocos: Bloco[];
}

const EMAIL = /([^\s@()]+@[^\s@()]+\.[a-z]{2,})/gi;
/** Vídeo do próprio site ("balcao-numismatico.pages.dev/video/x.mp4"): abre no mesmo endereço, sem sair do site. */
const VIDEO = /^balcao-numismatico\.pages\.dev(\/video\/[a-z0-9-]+\.mp4)$/;

function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function idDe(titulo: string): string {
  return semAcento(titulo).toLowerCase().replace(/^\d+\.\s*/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function lerConteudo(conteudo: string): Secao[] {
  const secoes: Secao[] = [];
  let atual: Secao = { titulo: null, id: null, blocos: [] };
  for (const linha of conteudo.split('\n')) {
    if (linha.startsWith('## ')) {
      if (atual.titulo !== null || atual.blocos.length > 0) secoes.push(atual);
      const titulo = linha.slice(3).trim();
      atual = { titulo, id: idDe(titulo), blocos: [] };
      continue;
    }
    const t = linha.trim();
    if (!t) continue;
    if (t.startsWith('- ')) {
      const ultimo = atual.blocos[atual.blocos.length - 1];
      if (ultimo?.tipo === 'lista') ultimo.itens.push(t.slice(2));
      else atual.blocos.push({ tipo: 'lista', itens: [t.slice(2)] });
    } else atual.blocos.push({ tipo: 'p', texto: t });
  }
  if (atual.titulo !== null || atual.blocos.length > 0) secoes.push(atual);
  return secoes;
}

function comLinks(texto: string): ReactNode {
  const partes = texto.split(EMAIL);
  return partes.map((p, i) => {
    if (i % 2 === 1)
      return (
        <a key={i} href={`mailto:${p}`}>
          {p}
        </a>
      );
    return (
      <Fragment key={i}>
        {p.split(/(\S+\.mp4)/).map((q, j) => {
          const v = VIDEO.exec(q);
          return v ? (
            <a key={j} href={v[1]}>
              {q}
            </a>
          ) : (
            q
          );
        })}
      </Fragment>
    );
  });
}

function Blocos({ blocos }: { blocos: Bloco[] }) {
  return (
    <>
      {blocos.map((b, i) =>
        b.tipo === 'lista' ? (
          <ul key={i}>
            {b.itens.map((it, j) => (
              <li key={j}>{comLinks(it)}</li>
            ))}
          </ul>
        ) : (
          <p key={i} className={b.texto.endsWith(':') && b.texto.length <= 60 ? 'leitura__rotulo' : undefined}>
            {comLinks(b.texto)}
          </p>
        ),
      )}
    </>
  );
}

export interface PropsLeitura {
  titulo: string;
  /** Linha abaixo do título (versão, data). */
  legenda?: ReactNode;
  conteudo: string;
  /** Mostra o índice das seções (textos longos). */
  indice?: boolean;
  /** Links ao pé ("Veja também"). */
  veja?: { href: string; rotulo: string }[];
  /** Algo entre o cabeçalho e o texto (ex.: atalho para a central de privacidade). */
  antes?: ReactNode;
}

export function Leitura({ titulo, legenda, conteudo, indice = false, veja, antes }: PropsLeitura) {
  const secoes = lerConteudo(conteudo);
  const comTitulo = secoes.filter((s): s is Secao & { titulo: string; id: string } => s.titulo !== null && s.id !== null);
  return (
    <article className="leitura">
      <header className="leitura__cabeca">
        <h1>{titulo}</h1>
        {legenda && <p className="leitura__legenda">{legenda}</p>}
      </header>
      {antes}
      {secoes[0]?.titulo === null && (
        <div className="leitura__abertura">
          <Blocos blocos={secoes[0].blocos} />
        </div>
      )}
      {indice && comTitulo.length > 2 && (
        <nav className="leitura__indice" aria-label="Nesta página">
          <h2>Nesta página</h2>
          <ol>
            {comTitulo.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`}>{s.titulo.replace(/^\d+\.\s*/, '')}</a>
              </li>
            ))}
          </ol>
        </nav>
      )}
      {comTitulo.map((s) => (
        <section key={s.id} className="leitura__secao" aria-labelledby={s.id}>
          <h2 id={s.id}>{s.titulo}</h2>
          <Blocos blocos={s.blocos} />
        </section>
      ))}
      {veja && veja.length > 0 && (
        <nav className="leitura__veja" aria-label="Veja também">
          <h2>Veja também</h2>
          <ul>
            {veja.map((v) => (
              <li key={v.href}>
                <Link href={v.href}>{v.rotulo}</Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </article>
  );
}
