/**
 * Simulador de contrato (L1f): servidor local que responde com os exemplos de
 * tests/fixtures/contrato/m1.json e valida cada entrada pelos contratos. Escuta SÓ em 127.0.0.1,
 * nunca acessa banco, rede externa nem variáveis de ambiente de segredo.
 *
 * Uso: npm run simular:contrato  (opções: --porta N, --encerrar-ao-fechar-stdin, --vida-max-s N)
 * Erros: envie o cabeçalho X-Simular-Erro com um código declarado na rota (ex.: LIMITE_ATINGIDO).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import * as C from '@balcao/shared/contratos';

const AQUI = dirname(fileURLToPath(import.meta.url));
const ARQUIVO = join(AQUI, '..', '..', 'fixtures', 'contrato', 'm1.json');
export const HOST = '127.0.0.1';
const LIMITE_JSON = 1024 * 1024;

interface Exemplo { entrada: Record<string, unknown>; status: number; saida?: unknown }
interface Fixtures { contrato_versao: number; rotas: Record<string, { valido: Exemplo; invalido: Exemplo }> }

const MENSAGENS: Partial<Record<C.CodigoErro, string>> = {
  VALIDACAO: 'Dados inválidos. Confira os campos.',
  NAO_AUTENTICADO: 'Entre para continuar.',
  CREDENCIAL_INVALIDA: 'E-mail ou senha incorretos.',
  NAO_ENCONTRADO: 'Não encontramos o que você procura.',
  VERSAO_ALTERADA: 'Este item mudou desde que você o abriu. Recarregue e tente de novo.',
  LIMITE_ATINGIDO: 'Muitas tentativas. Tente novamente mais tarde.',
  INDISPONIVEL: 'Serviço indisponível. Tente mais tarde.',
  REAUTENTICACAO_INCOMPLETA: C.MENSAGEM_REAUTENTICACAO_INCOMPLETA
};

export interface Simulador { server: Server; porta: number; url: string; encerrar: () => Promise<void> }

export async function iniciarSimulador(porta = 0): Promise<Simulador> {
  const fx = JSON.parse(readFileSync(ARQUIVO, 'utf8')) as Fixtures;
  if (fx.contrato_versao !== C.CONTRATO_VERSAO) throw new Error('Fixtures de outra versão do contrato.');

  const enviar = (res: ServerResponse, status: number, corpo: unknown, extra: Record<string, string> = {}) => {
    const cab: Record<string, string> = {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra
    };
    if (status === 204 || corpo === null) {
      res.writeHead(status, cab).end();
      return;
    }
    const texto = JSON.stringify(corpo);
    res.writeHead(status, { ...cab, 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(texto)) }).end(texto);
  };
  const erro = (res: ServerResponse, codigo: C.CodigoErro, campos?: Record<string, string>) => {
    const extra: { campos?: Record<string, string>; tentar_em?: string } = {};
    if (campos && Object.keys(campos).length) extra.campos = campos;
    const cab: Record<string, string> = {};
    if (codigo === 'LIMITE_ATINGIDO') {
      extra.tentar_em = new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      cab['retry-after'] = '60';
    }
    const env = C.montarErro(codigo, MENSAGENS[codigo] ?? 'Erro simulado.', randomUUID(), extra);
    const ok = C.EnvelopeErro.safeParse(env);
    if (!ok.success) return enviar(res, 500, { erro: 'envelope inválido no simulador' });
    enviar(res, C.statusDoCodigo(codigo), env, cab);
  };

  const lerCorpo = (req: IncomingMessage, limite: number): Promise<Buffer | null> =>
    new Promise((resolve) => {
      const partes: Buffer[] = [];
      let total = 0;
      let estourou = false;
      req.on('data', (b: Buffer) => {
        total += b.length;
        if (total > limite) estourou = true;
        else partes.push(b);
      });
      req.on('end', () => resolve(estourou ? null : Buffer.concat(partes)));
      req.on('error', () => resolve(null));
    });

  const camposDe = (issues: readonly { path: PropertyKey[]; message: string }[]) => {
    const o: Record<string, string> = {};
    for (const i of issues) {
      const k = i.path.map(String).join('.') || '(raiz)';
      if (!(k in o)) o[k] = i.message.slice(0, 280);
    }
    return o;
  };

  const tratar = async (req: IncomingMessage, res: ServerResponse) => {
    const host = (req.headers.host ?? '').split(':')[0];
    if (host !== HOST && host !== 'localhost') return erro(res, 'VALIDACAO', { host: 'Host não permitido' });
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    const metodo = (req.method ?? 'GET').toUpperCase();
    if (!url.pathname.startsWith('/api/')) return erro(res, 'NAO_ENCONTRADO');
    const caminho = url.pathname.slice(4);
    let achada: C.Rota | undefined;
    let params: Record<string, string> = {};
    let existeOutroMetodo = false;
    for (const r of C.ROTAS_M1) {
      const p = C.casarCaminho(r, caminho);
      if (!p) continue;
      if (r.metodo === metodo) { achada = r; params = p; break; }
      existeOutroMetodo = true;
    }
    if (!achada) return existeOutroMetodo ? erro(res, 'TIPO_NAO_SUPORTADO') : erro(res, 'NAO_ENCONTRADO');
    const r = achada;

    const corpoBruto = await lerCorpo(req, r.binario ? C.FOTO_MAX_BYTES : LIMITE_JSON);
    if (corpoBruto === null) return erro(res, 'CORPO_GRANDE');

    const query: Record<string, string | string[]> = {};
    for (const [k, v] of url.searchParams) query[k] = k in query ? [...([] as string[]).concat(query[k] as string), v] : v;
    const cabecalhos: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') cabecalhos[k] = v;

    let corpo: unknown = {};
    if (!r.binario && corpoBruto.length > 0) {
      if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return erro(res, 'TIPO_NAO_SUPORTADO');
      try { corpo = JSON.parse(corpoBruto.toString('utf8')); } catch { return erro(res, 'VALIDACAO', { corpo: 'JSON inválido' }); }
    }

    const campos: Record<string, string> = {};
    const checar = (nome: string, schema: import('zod').ZodType | undefined, valor: unknown) => {
      if (!schema) return null;
      const p = schema.safeParse(valor);
      if (p.success) return null;
      for (const [k, m] of Object.entries(camposDe(p.error.issues))) campos[`${nome}.${k}`] = m;
      return p.error.issues;
    };
    if (r.binario && corpoBruto.length === 0) return erro(res, 'VALIDACAO', { corpo: 'Corpo vazio' });
    const falhaCab = checar('cabecalhos', r.entrada.cabecalhos, cabecalhos);
    if (r.binario && falhaCab) {
      const primeira = String(falhaCab[0]?.path[0] ?? '');
      if (primeira === 'content-type') return erro(res, 'TIPO_NAO_SUPORTADO', campos);
      if (primeira === 'content-length') return erro(res, cabecalhos['content-length'] ? 'CORPO_GRANDE' : 'CONTENT_LENGTH_OBRIGATORIO', campos);
    }
    const falhas = [
      falhaCab,
      checar('corpo', r.entrada.corpo, corpo),
      checar('query', r.entrada.query, query),
      checar('params', r.entrada.params, params)
    ].filter(Boolean);
    if (falhas.length) return erro(res, 'VALIDACAO', campos);

    const pedido = req.headers['x-simular-erro'];
    if (typeof pedido === 'string') {
      const permitido = C.errosDaRota(r);
      if (!(permitido as string[]).includes(pedido)) return erro(res, 'VALIDACAO', { 'x-simular-erro': `Código não declarado nesta rota: ${pedido}` });
      return erro(res, pedido as C.CodigoErro);
    }

    const ex = fx.rotas[r.id]?.valido;
    if (!ex) return erro(res, 'ERRO_INTERNO');
    const saida = r.saidas[ex.status];
    const conf = saida?.safeParse(ex.saida ?? null);
    if (!conf?.success) return erro(res, 'ERRO_INTERNO');
    enviar(res, ex.status, ex.saida ?? null);
  };

  const server = createServer((req, res) => {
    tratar(req, res).catch(() => { if (!res.headersSent) erro(res, 'ERRO_INTERNO'); else res.end(); });
  });
  server.requestTimeout = 10_000;
  await new Promise<void>((ok, falha) => {
    server.once('error', falha);
    server.listen({ host: HOST, port: porta }, () => ok());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Endereço inesperado');
  return {
    server,
    porta: addr.port,
    url: `http://${HOST}:${addr.port}`,
    encerrar: () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      })
  };
}

function arg(nome: string): string | undefined {
  const i = process.argv.indexOf(nome);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const porta = Number(arg('--porta') ?? '0');
  if (!Number.isInteger(porta) || porta < 0 || porta > 65535) {
    console.error('Porta inválida.');
    process.exit(2);
  }
  const sim = await iniciarSimulador(porta);
  console.log(JSON.stringify({ escutando: sim.url, pid: process.pid, contrato_versao: C.CONTRATO_VERSAO }));
  let saindo = false;
  const sair = async () => {
    if (saindo) return;
    saindo = true;
    await sim.encerrar();
    process.exit(0);
  };
  process.on('SIGINT', sair);
  process.on('SIGTERM', sair);
  if (process.argv.includes('--encerrar-ao-fechar-stdin')) {
    process.stdin.on('end', sair);
    process.stdin.on('close', sair);
    process.stdin.resume();
  }
  const vida = Number(arg('--vida-max-s') ?? '0');
  if (vida > 0) setTimeout(sair, vida * 1000).unref();
}
