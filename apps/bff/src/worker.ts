/**
 * Entrada do Cloudflare Pages (_worker.js). O IP confiável é o cf-connecting-ip, que a própria
 * Cloudflare injeta (e sobrescreve). Fora do Pages este arquivo não é usado.
 * Sem armazém de valor único: /api/interno/tick responde 503 até o L6B ligar o banco.
 */
import { criarApp } from './app.ts';
import type { Env } from './config.ts';

const app = criarApp({
  ipConfiavel: (c) => c.req.raw.headers.get('cf-connecting-ip')
});

export default {
  fetch: (request: Request, env: Env): Response | Promise<Response> => app.fetch(request, env)
};
