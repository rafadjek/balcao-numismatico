import Fastify from 'fastify';
import cors from '@fastify/cors';
import { WhatsAppInboundSchema } from '@balcao/shared';
import { z } from 'zod';
import { store } from './store/memory-store';
import { WhatsAppBotFSM } from './services/whatsapp-fsm';
import { EvolutionClient, EvolutionWebhookPayload, parseEvolutionWebhook } from './services/evolution-client';
import { montarCarrosselFacebook, processarComentarioGatilhoFacebook } from './services/facebook-mirror';
import { gerarCatalogoDiarioHTML } from './services/pdf-catalog';
import { databasePool, verificarConexaoBanco } from './db/pool';
import { inicializarPersistenciaPostgres } from './store/postgres-persistence';

export function buildServer() {
  const app = Fastify({ logger: true });
  const evolution = new EvolutionClient();
  const bot = new WhatsAppBotFSM(undefined, evolution);

  app.register(cors, { origin: true });

  app.get('/health', async (_req, reply) => {
    try {
      const database = await verificarConexaoBanco();
      return { status: 'ok', service: 'balcao-numismatico-api', database: database ? 'connected' : 'demo' };
    } catch {
      return reply.code(503).send({ status: 'error', service: 'balcao-numismatico-api', database: 'disconnected' });
    }
  });

  app.get('/api/anuncios', async (req) => {
    const query = req.query as Record<string, string | undefined>;
    const items = store.listarAnuncios({
      q: query.q,
      categoria: query.categoria,
      periodo: query.periodo,
      tipo: query.tipo,
      material: query.material,
      conservacao: query.conservacao,
      oportunidade: query.oportunidade === 'true',
      precoMin: query.precoMin ? Number(query.precoMin) : undefined,
      precoMax: query.precoMax ? Number(query.precoMax) : undefined
    });
    return { total: items.length, items };
  });

  app.get('/api/anuncios/:codigo', async (req, reply) => {
    const { codigo } = req.params as { codigo: string };
    const anuncio = store.buscarPorCodigo(codigo.startsWith('#') ? codigo : `#${codigo}`);
    if (!anuncio) return reply.code(404).send({ error: 'Anúncio não encontrado' });
    return anuncio;
  });

  app.post('/api/anuncios/:codigo/vendido', async (req, reply) => {
    const { codigo } = req.params as { codigo: string };
    const code = codigo.startsWith('#') ? codigo : `#${codigo}`;
    const res = store.marcarVendido(code);
    if (!res.ok) return reply.code(404).send({ error: res.erro });
    await store.aguardarPersistencia();
    return { ok: true, anuncio: res.anuncio };
  });

  app.get('/api/catalogo-referencia', async () => ({
    items: store.listarCatalogoReferencia()
  }));

  app.get('/api/radar', async (req) => {
    const { telefone } = req.query as { telefone?: string };
    return { items: store.listarRadares(telefone) };
  });

  app.post('/api/radar', async (req) => {
    const body = req.body as {
      usuario_telefone: string;
      tipo_alerta: 'peca_especifica' | 'lote_revenda';
      palavra_chave?: string;
      apenas_oportunidades?: boolean;
    };
    const novo = store.adicionarRadar({
      id: `radar-${Date.now()}`,
      usuario_telefone: body.usuario_telefone,
      tipo_alerta: body.tipo_alerta,
      palavra_chave: body.palavra_chave ?? null,
      apenas_oportunidades: Boolean(body.apenas_oportunidades),
      ativo: true,
      criado_em: new Date().toISOString()
    });
    await store.aguardarPersistencia();
    return { ok: true, alerta: novo };
  });

  app.get('/api/catalogo-pdf', async (_req, reply) => {
    const ativos = store.listarAnuncios({ status: 'ativo' });
    const html = gerarCatalogoDiarioHTML(ativos);
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.post('/api/webhooks/whatsapp', async (req, reply) => {
    const parsed = WhatsAppInboundSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: z.flattenError(parsed.error) });
    const res = await bot.handleInbound(parsed.data);
    await store.aguardarPersistencia();
    await evolution.sendOutbound(res.outbound);
    return res;
  });

  app.post('/api/webhooks/evolution', async (req) => {
    const inbound = parseEvolutionWebhook(req.body as EvolutionWebhookPayload);
    if (!inbound) return { ignored: true, reason: 'Evento não processável' };
    const res = await bot.handleInbound(inbound);
    await store.aguardarPersistencia();
    await evolution.sendOutbound(res.outbound);
    return res;
  });

  app.get('/api/whatsapp/status', async () => evolution.getConnectionState());

  app.post('/api/webhooks/facebook/comentario', async (req, reply) => {
    const body = req.body as { codigo_num: string; comentario: string };
    const anuncio = store.buscarPorCodigo(body.codigo_num);
    if (!anuncio) return reply.code(404).send({ error: 'Anúncio não encontrado' });
    return {
      carrossel: montarCarrosselFacebook(anuncio),
      messenger: processarComentarioGatilhoFacebook(body.comentario, anuncio)
    };
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 3001);
  const server = buildServer();
  inicializarPersistenciaPostgres()
    .then(() => server.listen({ port, host: '0.0.0.0' }))
    .catch((err) => {
      server.log.error(err);
      process.exit(1);
    });

  const closePool = () => databasePool?.end().catch((err) => console.error('Erro ao encerrar pool PostgreSQL:', err));
  process.once('SIGINT', closePool);
  process.once('SIGTERM', closePool);
}
