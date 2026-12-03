/**
 * Entrada do Cloudflare Pages (_worker.js). Só o handler padrão: a montagem fica em worker-montar.ts.
 * O IP confiável é o cf-connecting-ip, que a própria Cloudflare injeta (e sobrescreve).
 */
import { montarWorker } from './worker-montar.ts';

export default montarWorker();
