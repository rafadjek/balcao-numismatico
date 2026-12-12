/**
 * App Hono único do BFF. Sem módulos do Node: roda nos testes (Node) e vira _worker.js no Pages.
 * Adaptadores (IP confiável, ambiente) entram por parâmetro; o do Node fica em ./node.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { ContagensTick, Saude, montarErro, statusDoCodigo, type CodigoErro } from '@balcao/shared/contratos';
import { lerConfig, type Config, type Env } from './config.ts';
import { ErroApi, respostaErro } from './erros.ts';
import { criarNoncesNoBanco, verificarAssinatura } from './interno.ts';
import { executarTick } from './tick.ts';
import { protecoesDeEscrita, type LimitadorFluxo } from './protecoes.ts';
import { corpoValidado } from './validar.ts';
import type { ArmazemNonces, Contexto, IpConfiavel, ResolvedorSessao, Variaveis } from './tipos.ts';
import { ipHmac } from './ip.ts';
import type { ArmazenamentoPort, AuthPort, Banco, IaPort, ProcessadorPort } from './portas.ts';
import { registrarRotasContas } from './rotas-contas.ts';
import { registrarRotasAnuncios } from './rotas-anuncios.ts';
import { registrarRotasModeracao } from './rotas-moderacao.ts';
import { registrarRotasNegociacao } from './rotas-negociacao.ts';
import { registrarRotasBackup } from './rotas-backup.ts';
import { registrarRotasIa } from './rotas-ia.ts';
import { registrarRotasM3 } from './rotas-m3.ts';
import { registrarRotasM4 } from './rotas-m4.ts';
import { criarLimiteIp, foraDoLimite, type OpcoesLimiteIp } from './limite-ip.ts';
import { criarFacebookGraph, type ConfigFacebook, type FacebookPort } from './facebook.ts';

export interface OpcoesApp {
  /** Adaptador do IP confiável. Cabeçalhos do cliente nunca entram aqui. */
  ipConfiavel: IpConfiavel;
  /** De onde vêm as variáveis. Padrão: bindings do Worker (c.env). O adaptador do Node passa as suas. */
  lerEnv?: (c: Contexto) => Env | undefined;
  agora?: () => number;
  nonces?: ArmazemNonces;
  resolverSessao?: ResolvedorSessao;
  /** Contas (L2B1b): banco e Auth entram por portas. Sem as duas, as rotas de conta não existem (404). */
  banco?: Banco;
  auth?: AuthPort;
  /** Anúncios (L3B1b): processador e Storage entram por portas (simulados até o L3B2). */
  processador?: ProcessadorPort;
  armazenamento?: ArmazenamentoPort;
  /** IA por foto (M2). Padrão: o Gemini real, montado pela configuração (GOOGLE_GEMINI_API_KEY, GEMINI_MODELOS); os testes passam o simulado. */
  ia?: IaPort;
  /** Página do Facebook (M4). Padrão: a Graph API real com FACEBOOK_PAGINA_ID e FACEBOOK_TOKEN; os testes passam o simulado. */
  facebook?: (cfg: ConfigFacebook) => FacebookPort;
  /** Só os testes: endereço e fetch do Numista simulado (a chave vem sempre da config). */
  numista?: { base?: string; fetch?: typeof fetch };
  /** 0510: cotação do metal. Só liga quando informada (o Worker liga; os testes passam a deles ou nenhuma). */
  metal?: { base?: string; fetch?: typeof fetch };
  /** Como o corpo da foto segue em fluxo com tamanho fixo. Padrão: limitador em JS. O Worker usa o nativo (prova R4). */
  limitarFluxo?: LimitadorFluxo;
  /** Limite de pedidos por IP e por minuto (só no Worker de produção; os testes locais compartilham um IP). */
  limiteIp?: OpcoesLimiteIp;
  /** index.html da SPA (para o HTML de /anuncio/:codigo). */
  modeloHtml?: () => Promise<string | null>;
  buscaPorMinuto?: number;
  /** Registro de eventos sem dado pessoal (rota, método, status, req_id). */
  log?: (e: Record<string, unknown>) => void;
  /** Piso de tempo do cadastro e da recuperação (mesma duração em todos os casos). Padrão 300 ms; calibrar em R3. */
  tempoMinimoMs?: number;
  /** Rotas extras (só os testes usam). */
  rotasExtras?: (app: Hono<{ Bindings: Env; Variables: Variaveis }>, apoio: { ipHmac: (c: Contexto) => Promise<string> }) => void;
}

/** A38: nenhuma rota aceita telefone (ou número) como parâmetro de consulta. */
const PARAM_TELEFONE = /^(telefone|tel|fone|phone|celular|whatsapp|numero|number|msisdn)/i;
function recusarTelefoneNaConsulta(c: Contexto): void {
  for (const k of new URL(c.req.url).searchParams.keys()) {
    if (PARAM_TELEFONE.test(k)) throw new ErroApi('VALIDACAO', 'Parâmetro não aceito.');
  }
}

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function cabecalhos(res: Response, caminho: string): void {
  const h = res.headers;
  h.set('Content-Security-Policy', CSP);
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'no-referrer');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  h.set('Strict-Transport-Security', 'max-age=31536000');
  if (caminho === '/api' || caminho.startsWith('/api/')) h.set('Cache-Control', 'no-store');
  // A40: mesma origem. Nenhuma resposta (nem erro ou OPTIONS) leva Access-Control-*.
  for (const k of [...h.keys()]) if (k.toLowerCase().startsWith('access-control-')) h.delete(k);
}

export function criarApp(op: OpcoesApp) {
  const agora = op.agora ?? Date.now;
  const lerEnv = op.lerEnv ?? ((c: Contexto) => c.env);
  const app = new Hono<{ Bindings: Env; Variables: Variaveis }>({ strict: false });
  const limiteIp = op.limiteIp ? criarLimiteIp(op.limiteIp, agora) : null;

  app.use('*', async (c, next) => {
    c.set('reqId', crypto.randomUUID());
    try {
      const cfg = lerConfig(lerEnv(c));
      if (!cfg.ok) {
        // Falha fechada: nada além do envelope. O motivo não sai (nem vai para o log com valores).
        c.res = respostaErro(c, 'INDISPONIVEL', 'Serviço indisponível. Tente mais tarde.');
      } else {
        c.set('config', cfg.config as Config);
        if (limiteIp && !foraDoLimite(c.req.path)) {
          const r = limiteIp(op.ipConfiavel(c) ?? 'desconhecido', c.req.method !== 'GET' && c.req.method !== 'HEAD');
          if (!r.ok) throw new ErroApi('LIMITE_ATINGIDO', 'Muitos pedidos deste endereço. Espere um pouco e tente de novo.', undefined, { retryAfter: r.retryAfterS });
        }
        await protecoesDeEscrita(c, op.limitarFluxo);
        recusarTelefoneNaConsulta(c);
        await next();
      }
    } catch (e) {
      c.res = tratarErro(c, e);
    }
    cabecalhos(c.res, c.req.path);
    // O token da exportação é credencial (link de 24 h): nunca vai para o log.
    op.log?.({ req_id: c.get('reqId'), rota: c.req.path.replace(/^(\/api\/conta\/exportacoes\/)[^/]+/, '$1:token'), metodo: c.req.method, status: c.res.status });
  });

  const tratarErro = (c: Contexto, e: unknown): Response => {
    if (e instanceof ErroApi) return respostaErro(c, e.codigo, e.message, e.campos, e.espera);
    // Só o tipo do erro e a 1ª linha (sem corpo do pedido): o suficiente para achar a causa no log.
    op.log?.({ req_id: c.get('reqId'), evento: 'erro_interno', tipo: e instanceof Error ? e.name : typeof e, msg: (e instanceof Error ? e.message : String(e)).split('\n')[0]?.slice(0, 160) });
    return respostaErro(c, 'ERRO_INTERNO', 'Erro interno.');
  };
  app.onError((e, c) => tratarErro(c as Contexto, e));
  app.notFound((c) => respostaErro(c as Contexto, 'NAO_ENCONTRADO', 'Não encontramos o que você procura.'));

  app.get('/api/saude', (c) => c.json(Saude.parse({ estado: 'ok', versao: c.get('config').versao })));

  // Valor único no banco quando houver banco (o Worker não guarda estado); memória só quando o teste passar a sua.
  const nonces = op.nonces ?? (op.banco ? criarNoncesNoBanco(op.banco) : undefined);
  const fabricaFacebook = op.facebook ?? ((cfg: ConfigFacebook) => criarFacebookGraph(cfg));
  app.post('/api/interno/tick', async (c) => {
    await verificarAssinatura(c, c.get('config').tickHmac, agora(), nonces);
    const { lote } = corpoValidado(c, z.strictObject({ lote: z.number().int().min(1).max(5) }));
    const contagens: Record<string, number> = op.banco
      ? await executarTick({
        banco: op.banco, auth: op.auth, armazenamento: op.armazenamento, log: op.log ?? (() => undefined), site: c.get('config').siteOrigin, midiaHmac: c.get('config').midiaHmac, agora,
        ...(c.get('config').facebook ? { facebook: { cfg: c.get('config').facebook as ConfigFacebook, porta: fabricaFacebook(c.get('config').facebook as ConfigFacebook) } } : {}),
        ...(c.get('config').numista ? { numista: { chave: (c.get('config').numista as { chave: string }).chave, ...op.numista } } : {}),
        ...(op.metal ? { metal: op.metal } : {})
      }, c.get('reqId'), lote)
      : { processados: 0 };
    return c.json(ContagensTick.parse({ contagens }));
  });

  if (op.banco && op.auth) {
    registrarRotasContas(app, { banco: op.banco, auth: op.auth, ipConfiavel: op.ipConfiavel, tempoMinimoMs: op.tempoMinimoMs ?? 300, log: op.log ?? (() => undefined), agora, iaFixa: Boolean(op.ia) });
  }

  if (op.banco) {
    registrarRotasAnuncios(app, {
      banco: op.banco, ipConfiavel: op.ipConfiavel, log: op.log ?? (() => undefined), agora, processador: op.processador, armazenamento: op.armazenamento,
      modeloHtml: op.modeloHtml, buscaPorMinuto: op.buscaPorMinuto
    });
    registrarRotasModeracao(app, { banco: op.banco, ipConfiavel: op.ipConfiavel, log: op.log ?? (() => undefined), agora });
    registrarRotasNegociacao(app, { banco: op.banco, ipConfiavel: op.ipConfiavel, log: op.log ?? (() => undefined), agora });
    registrarRotasBackup(app, { banco: op.banco, agora, nonces, log: op.log ?? (() => undefined) });
    registrarRotasM3(app, {
      banco: op.banco, ipConfiavel: op.ipConfiavel, log: op.log ?? (() => undefined), agora, nonces, processador: op.processador, armazenamento: op.armazenamento,
      ...(op.ia ? { ia: op.ia } : {})
    });
    registrarRotasM4(app, { banco: op.banco, ipConfiavel: op.ipConfiavel, log: op.log ?? (() => undefined), armazenamento: op.armazenamento, fabricaFacebook });
    registrarRotasIa(app, { banco: op.banco, ipConfiavel: op.ipConfiavel, log: op.log ?? (() => undefined), armazenamento: op.armazenamento, ...(op.ia ? { ia: op.ia } : {}) });
  }

  op.rotasExtras?.(app, {
    ipHmac: async (c) => {
      const ip = op.ipConfiavel(c);
      return ipHmac(ip ?? 'desconhecido', c.get('config').limiteHmacChave);
    }
  });
  return app;
}

export type { CodigoErro };
export { montarErro, statusDoCodigo };
