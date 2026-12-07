/** Proteções comuns de toda requisição (plano 10 e 15.2): Origin, Content-Length, tamanho, tipo e JSON. */
import type { Contexto, CorpoFluxo } from './tipos.ts';
import { ErroApi } from './erros.ts';

export const MIB = 1024 * 1024;
export const LIMITE_PADRAO = 1 * MIB;
export const LIMITE_FOTO = 8 * MIB;
/** Foto do robô do WhatsApp: JSON assinado com a imagem em base64 (até 8 MiB decodificados) e alguns campos curtos. */
export const LIMITE_FOTO_ROBO = 4 * Math.ceil(LIMITE_FOTO / 3) + 4096;
const METODOS_SEGUROS = new Set(['GET', 'HEAD', 'OPTIONS']);
const METODOS_COM_CORPO = new Set(['POST', 'PUT', 'PATCH']);
const JSON_OK = /^application\/json(\s*;\s*charset=utf-8)?$/i;
const IMAGEM_OK = /^image\/(jpeg|png|webp)$/i;

export const ehInterna = (caminho: string): boolean => caminho.startsWith('/api/interno/');
const ehFoto = (caminho: string): boolean => caminho === '/api/fotos';

export const politicaDe = (caminho: string) =>
  ehFoto(caminho) ? { limite: LIMITE_FOTO, tipo: IMAGEM_OK, json: false }
    : caminho === '/api/interno/robo/foto' ? { limite: LIMITE_FOTO_ROBO, tipo: JSON_OK, json: true }
      : { limite: LIMITE_PADRAO, tipo: JSON_OK, json: true };

/** Ordem: Origin exata, Content-Length (411), tamanho (413), tipo (415), leitura limitada (413), JSON (400). */
export async function protecoesDeEscrita(c: Contexto, limitar: LimitadorFluxo = limitarFluxo): Promise<void> {
  const metodo = c.req.method.toUpperCase();
  if (METODOS_SEGUROS.has(metodo)) return;
  const caminho = c.req.path;
  const origem = c.req.raw.headers.get('origin');
  if (ehInterna(caminho)) {
    // Chamada de servidor: sem Origin. Se vier um, é navegador: recusa. A autenticação é o HMAC da rota.
    if (origem !== null) throw new ErroApi('CSRF_INVALIDO', 'Origem não permitida.');
  } else if (origem === null || origem !== c.get('config').siteOrigin) {
    throw new ErroApi('CSRF_INVALIDO', 'Origem não permitida.');
  }

  const cl = c.req.raw.headers.get('content-length');
  const te = c.req.raw.headers.get('transfer-encoding');
  const temCorpo = METODOS_COM_CORPO.has(metodo) || te !== null || (cl !== null && cl !== '0');
  if (!temCorpo) return;
  if (cl === null) throw new ErroApi('CONTENT_LENGTH_OBRIGATORIO', 'Informe o tamanho do corpo (Content-Length).');
  if (!/^\d{1,12}$/.test(cl)) throw new ErroApi('VALIDACAO', 'Content-Length inválido.');
  const declarado = Number(cl);
  const pol = politicaDe(caminho);
  if (declarado > pol.limite) throw new ErroApi('CORPO_GRANDE', 'Corpo acima do limite permitido.');
  if (declarado === 0) {
    c.set('corpoBytes', new Uint8Array(0));
    return;
  }
  if (!pol.tipo.test(c.req.raw.headers.get('content-type') ?? '')) throw new ErroApi('TIPO_NAO_SUPORTADO', 'Tipo de conteúdo não aceito.');

  // Foto: nada de ler o corpo aqui (ler 8 MiB em JS custa ~40 ms de CPU no Worker; o limite é 8). Vai em fluxo, limitado ao
  // tamanho declarado, para o processador, que confere assinatura, tamanho real e conteúdo (plano B de D1, prova R4).
  if (ehFoto(caminho)) {
    const corpo = c.req.raw.body;
    if (!corpo) throw new ErroApi('VALIDACAO', 'O tamanho do corpo difere do Content-Length.');
    c.set('corpoFluxo', limitar(corpo, declarado));
    return;
  }

  // Bytes realmente lidos, nunca só o cabeçalho.
  const leitor = c.req.raw.body?.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  if (leitor) {
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      total += value.byteLength;
      if (total > pol.limite) {
        await leitor.cancel().catch(() => undefined);
        throw new ErroApi('CORPO_GRANDE', 'Corpo acima do limite permitido.');
      }
      partes.push(value);
    }
  }
  if (total !== declarado) throw new ErroApi('VALIDACAO', 'O tamanho do corpo difere do Content-Length.');
  const corpo = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    corpo.set(p, pos);
    pos += p.byteLength;
  }
  c.set('corpoBytes', corpo);
  if (pol.json) {
    try {
      c.set('corpoJson', JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(corpo)));
    } catch {
      throw new ErroApi('VALIDACAO', 'JSON inválido.');
    }
  }
}

export type LimitadorFluxo = (origem: ReadableStream<Uint8Array<ArrayBuffer>>, tamanho: number) => CorpoFluxo;

/**
 * Fixa o tamanho do fluxo em JS: corta (erro) ao passar do declarado e acusa se terminar antes. Sem copiar bytes, mas cada
 * pedaço passa por JS: no Worker isso custou 178–220 ms de CPU com 8 MiB (R4, 03/12). Lá entra o limitador nativo
 * (worker-montar.ts); este fica para o Node e os testes.
 */
export function limitarFluxo(origem: ReadableStream<Uint8Array<ArrayBuffer>>, tamanho: number): CorpoFluxo {
  let total = 0;
  let falha: 'grande' | 'curto' | null = null;
  const t = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(parte, ctl) {
      total += parte.byteLength;
      if (total > tamanho) {
        falha = 'grande';
        ctl.error(new Error('corpo acima do tamanho declarado'));
        return;
      }
      ctl.enqueue(parte);
    },
    flush(ctl) {
      if (total !== tamanho) {
        falha = 'curto';
        ctl.error(new Error('corpo menor que o tamanho declarado'));
      }
    }
  });
  return { fluxo: origem.pipeThrough(t), tamanho, falha: () => falha };
}
