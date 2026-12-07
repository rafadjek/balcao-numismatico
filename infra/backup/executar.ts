/**
 * Os três modos do backup (plano 12): diário, completo e limpeza. Tudo entra por dependências (fonte = BFF, destino, banco,
 * relógio, chave pública), para os testes rodarem com pasta local, banco local e relógio simulado. Nada é enviado a lugar real
 * enquanto a R5 não aprovar o destino: quem escolhe o destino é o cli.ts.
 *   diario   -> linhas de supressão dos últimos 37 dias, cifradas, enviadas e conferidas; só então o banco marca como exportadas.
 *   completo -> dump (retrato consistente) restaurado e conferido num banco local NOVO, cifrado, enviado e conferido; fotos novas
 *               (só as que o destino não tem), mapa cifrado, manifesto de retenção e, por último, o arquivo final.
 *   limpeza  -> planejarLimpeza() sobre a listagem real do destino; apaga sem lixeira e confere que sumiu.
 */
import { cifrarConferido, chaveTemporaria, sha256, type ChaveTemporaria } from './cifra.ts';
import { enviarConferido, type Destino } from './destino.ts';
import { ErroBackup, type ResultadoDump, type Retrato } from './dump.ts';
import type { Fonte } from './fonte.ts';
import { empacotar } from './pacote.ts';
import { planejarLimpeza } from './limpeza.ts';
import {
  conferirConjunto, diaUtc, execCurta, json, lerNome, nomeDatado, nomeFoto, type Conjunto, type Final, type Manifesto, type RefArquivo,
} from './manifesto.ts';

export interface DepsExecucao {
  fonte: Fonte;
  destino: Destino;
  /** Chave pública age de longo prazo (a privada nunca entra aqui). */
  publica: string;
  agora: () => Date;
  log: (etapa: string, ok: boolean, detalhe?: string) => void;
}
export interface DepsCompleto extends DepsExecucao {
  /** Dump + retrato + fotos ativas no mesmo retrato. */
  dump: () => Promise<ResultadoDump>;
  /** Restaura o dump num banco local NOVO e confere contra o retrato (lança se divergir). */
  verificarRestauracao: (dump: Uint8Array, retrato: Retrato) => Promise<void>;
  /** Lista de fotos ativas quando o dump falhar (o manifesto de fotos sai mesmo sem o dump). */
  fotosAtivas: () => Promise<string[]>;
  /** O diário desta execução falhou: nenhum dump sobe (o manifesto de fotos ainda sai). */
  semDump?: boolean;
}

export interface ResultadoModo {
  ok: boolean;
  codigo?: string;
}

const codigoDe = (e: unknown): string => (e instanceof ErroBackup ? e.codigo : 'FALHA');

// ------------------------------------------------------------------------------------------------ diário
export async function executarDiario(d: DepsExecucao): Promise<ResultadoModo & { linhas?: number }> {
  try {
    const plano = await d.fonte.iniciar('diario');
    const exec = plano.execucao_id;
    const linhas: unknown[] = [];
    let cursor: string | undefined;
    for (let pagina = 0; pagina < 10_000; pagina++) {
      const r = await d.fonte.diario(exec, cursor);
      linhas.push(...r.linhas);
      if (!r.proximo_cursor) break;
      cursor = r.proximo_cursor;
    }
    d.log('diario: linhas lidas', true);
    const agora = d.agora();
    const temp = await chaveTemporaria();
    const { cifrado } = await cifrarConferido(json({ versao: 1, tipo: 'diario', execucao: exec, gerado_em: agora.toISOString(), linhas }), d.publica, temp);
    const nome = nomeDatado('diario', diaUtc(agora), execCurta(exec));
    const hash = await enviarConferido(d.destino, nome, cifrado);
    d.log('diario: enviado e conferido', true);
    const c = await d.fonte.concluir(exec, hash);
    if (!c.confirmado) throw new ErroBackup('CONCLUSAO_RECUSADA');
    d.log('diario: concluido', true);
    return { ok: true, linhas: linhas.length };
  } catch (e) {
    d.log('diario', false, codigoDe(e));
    return { ok: false, codigo: codigoDe(e) };
  }
}

// ------------------------------------------------------------------------------------------------ leitura dos conjuntos no destino
/** Lê e confere todos os conjuntos (dia + execução) de manifesto/final que existem no destino. */
export async function lerConjuntos(destino: Destino): Promise<Conjunto[]> {
  const arquivos = await destino.listar();
  const grupos = new Map<string, { dia: string; exec: string; nomes: string[] }>();
  for (const a of arquivos) {
    const n = lerNome(a.nome);
    if (!n || n.tipo === 'foto' || n.tipo === 'diario') continue;
    const k = `${n.dia}-${n.exec}`;
    const g = grupos.get(k) ?? { dia: n.dia, exec: n.exec, nomes: [] };
    g.nomes.push(a.nome);
    grupos.set(k, g);
  }
  const out: Conjunto[] = [];
  for (const g of grupos.values()) {
    const temM = g.nomes.includes(nomeDatado('manifesto', g.dia, g.exec));
    const temF = g.nomes.includes(nomeDatado('final', g.dia, g.exec));
    if (!temM && !temF) { out.push({ estado: 'incompleto', ...g }); continue; }
    const m = temM ? await destino.ler(nomeDatado('manifesto', g.dia, g.exec)) : null;
    const f = temF ? await destino.ler(nomeDatado('final', g.dia, g.exec)) : null;
    // Listado mas ilegível (falha de leitura no destino) nunca vira "incompleto": conta como corrompido e trava a limpeza de fotos.
    if ((temM && m === null) || (temF && f === null)) { out.push({ estado: 'corrompido', ...g }); continue; }
    out.push(conferirConjunto(g.dia, g.exec, m, f, g.nomes));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ completo
async function enviarFotos(d: DepsCompleto, exec: string, ids: string[], temp: ChaveTemporaria): Promise<{ fotos: RefArquivo[]; mapa: Array<{ id: string; nome: string }> }> {
  // O que já está no destino e conferido: manifesto válido mais recente + listagem atual (mesmo nome e mesmo tamanho).
  const conjuntos = (await lerConjuntos(d.destino)).filter((c): c is Extract<Conjunto, { estado: 'valido' }> => c.estado === 'valido')
    .sort((a, b) => Date.parse(b.manifesto.gerado_em) - Date.parse(a.manifesto.gerado_em));
  const conhecidas = new Map<string, RefArquivo>();
  for (const c of conjuntos.slice(0, 3)) for (const f of c.manifesto.fotos) if (!conhecidas.has(f.nome)) conhecidas.set(f.nome, f);
  const noDestino = new Map((await d.destino.listar()).map((a) => [a.nome, a.tamanho]));
  const fotos: RefArquivo[] = [];
  const mapa: Array<{ id: string; nome: string }> = [];
  for (let i = 0; i < ids.length; i += 100) {
    const lote = ids.slice(i, i + 100);
    const r = await d.fonte.objetos(exec, lote);
    for (const o of r.objetos) {
      const nome = nomeFoto(o.nome);
      const ja = conhecidas.get(nome);
      if (ja && noDestino.get(nome) === ja.tamanho) {
        fotos.push(ja);
      } else {
        // O link do backup vale 60 s e o lote é de até 100: com muitas fotos novas (cifrar + enviar uma a uma) os últimos links
        // venciam no meio (FOTO_INACESSIVEL, 07/12/2026). Faltando menos de 30 s, pede um link novo só para esta foto.
        let url: string | undefined = o.url;
        if (Date.parse(o.expira_em) - d.agora().getTime() < 30_000) url = (await d.fonte.objetos(exec, [o.id])).objetos[0]?.url;
        if (!url) throw new ErroBackup('FOTO_INACESSIVEL');
        const bytes = await d.fonte.baixar(url);
        const { cifrado } = await cifrarConferido(bytes, d.publica, temp);
        const sha = await enviarConferido(d.destino, nome, cifrado);
        fotos.push({ nome, sha256: sha, tamanho: cifrado.length });
      }
      mapa.push({ id: o.id, nome });
    }
  }
  return { fotos: fotos.sort((a, b) => (a.nome < b.nome ? -1 : 1)), mapa };
}

export async function executarCompleto(d: DepsCompleto): Promise<ResultadoModo & { dump: boolean; fotos: number }> {
  let exec: string;
  try {
    exec = (await d.fonte.iniciar('completo')).execucao_id;
  } catch (e) {
    d.log('completo: iniciar', false, codigoDe(e));
    return { ok: false, codigo: codigoDe(e), dump: false, fotos: 0 };
  }
  const agora = d.agora();
  const dia = diaUtc(agora);
  const curta = execCurta(exec);
  const temp = await chaveTemporaria();
  let refDump: RefArquivo | null = null;
  let ids: string[] | null = null;
  let falhaDump: string | undefined = d.semDump ? 'DIARIO_FALHOU' : undefined;
  if (!d.semDump) {
    try {
      const r = await d.dump();
      ids = r.fotosAtivas;
      d.log('completo: dump gerado', true);
      await d.verificarRestauracao(r.dump, r.retrato);
      d.log('completo: restauracao conferida', true);
      const { cifrado } = await cifrarConferido(empacotar(r.dump, r.retrato), d.publica, temp);
      const nome = nomeDatado('dump', dia, curta);
      const sha = await enviarConferido(d.destino, nome, cifrado);
      refDump = { nome, sha256: sha, tamanho: cifrado.length };
      d.log('completo: dump enviado e conferido', true);
    } catch (e) {
      falhaDump = codigoDe(e);
      d.log('completo: dump', false, falhaDump);
    }
  }
  try {
    const lista = ids ?? (await d.fotosAtivas());
    const { fotos, mapa } = await enviarFotos(d, exec, lista, temp);
    d.log('completo: fotos conferidas', true);
    const mapaCifrado = (await cifrarConferido(json({ versao: 1, tipo: 'mapa', dia, execucao: curta, fotos: mapa }), d.publica, temp)).cifrado;
    const nomeMapa = nomeDatado('mapa', dia, curta);
    const refMapa: RefArquivo = { nome: nomeMapa, sha256: await enviarConferido(d.destino, nomeMapa, mapaCifrado), tamanho: mapaCifrado.length };
    const manifesto: Manifesto = { versao: 1, tipo: 'retencao', dia, execucao: curta, gerado_em: agora.toISOString(), total_banco: fotos.length, fotos, dump: refDump, mapa: refMapa };
    const bm = json(manifesto);
    const nomeM = nomeDatado('manifesto', dia, curta);
    await enviarConferido(d.destino, nomeM, bm);
    const final: Final = { versao: 1, tipo: 'final', dia, execucao: curta, gerado_em: d.agora().toISOString(), manifesto: { nome: nomeM, sha256: sha256(bm) } };
    const hashFinal = await enviarConferido(d.destino, nomeDatado('final', dia, curta), json(final));
    d.log('completo: manifesto e final enviados', true);
    if (falhaDump) return { ok: false, codigo: falhaDump, dump: false, fotos: fotos.length };
    const c = await d.fonte.concluir(exec, hashFinal);
    if (!c.confirmado) throw new ErroBackup('CONCLUSAO_RECUSADA');
    d.log('completo: concluido', true);
    return { ok: true, dump: true, fotos: fotos.length };
  } catch (e) {
    d.log('completo: fotos e manifesto', false, codigoDe(e));
    return { ok: false, codigo: falhaDump ?? codigoDe(e), dump: refDump !== null, fotos: 0 };
  }
}

// ------------------------------------------------------------------------------------------------ limpeza
export async function executarLimpeza(d: DepsExecucao): Promise<ResultadoModo & { apagados: number; alertas: string[] }> {
  let exec: string;
  try {
    exec = (await d.fonte.iniciar('limpeza')).execucao_id;
  } catch (e) {
    d.log('limpeza: iniciar', false, codigoDe(e));
    return { ok: false, codigo: codigoDe(e), apagados: 0, alertas: [] };
  }
  try {
    const arquivos = await d.destino.listar();
    const plano = planejarLimpeza(arquivos, await lerConjuntos(d.destino), d.agora());
    for (const nome of plano.apagar) await d.destino.apagar(nome);
    const sobrou = new Set((await d.destino.listar()).map((a) => a.nome));
    if (plano.apagar.some((n) => sobrou.has(n))) throw new ErroBackup('APAGAR_NAO_CONFIRMADO');
    d.log('limpeza: apagados e conferidos', true);
    if (plano.alertas.length) {
      for (const a of plano.alertas) d.log('limpeza: fotos mantidas', false, a);
      return { ok: false, codigo: plano.alertas[0], apagados: plano.apagar.length, alertas: plano.alertas };
    }
    const c = await d.fonte.concluir(exec, sha256(json({ apagados: plano.apagar })));
    if (!c.confirmado) throw new ErroBackup('CONCLUSAO_RECUSADA');
    return { ok: true, apagados: plano.apagar.length, alertas: [] };
  } catch (e) {
    d.log('limpeza', false, codigoDe(e));
    return { ok: false, codigo: codigoDe(e), apagados: 0, alertas: [] };
  }
}

/** Ordem e independência (plano 12): diário primeiro; se ele falhar, nenhum dump sobe; dump falhando não para a limpeza. */
export async function executarModos(modos: ReadonlyArray<'diario' | 'completo' | 'limpeza'>, d: DepsCompleto): Promise<Record<string, ResultadoModo>> {
  const r: Record<string, ResultadoModo> = {};
  let diarioOk = true;
  if (modos.includes('diario')) {
    r.diario = await executarDiario(d);
    diarioOk = r.diario.ok;
  }
  if (modos.includes('completo')) r.completo = await executarCompleto({ ...d, semDump: !diarioOk });
  if (modos.includes('limpeza')) r.limpeza = await executarLimpeza(d);
  return r;
}
