/**
 * Entrada do Cloudflare Pages (_worker.js). O IP confiável é o cf-connecting-ip, que a própria
 * Cloudflare injeta (e sobrescreve). Fora do Pages este arquivo não é usado.
 * Sem banco ainda (adaptador real na L2B2): /api/interno/tick responde 503, porque o valor único só é gravado no banco.
 */
import { criarApp } from './app.ts';
import type { Env } from './config.ts';

const app = criarApp({
  ipConfiavel: (c) => c.req.raw.headers.get('cf-connecting-ip')
});

export default {
  fetch: (request: Request, env: Env): Response | Promise<Response> => app.fetch(request, env)
};
