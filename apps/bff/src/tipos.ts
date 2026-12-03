import type { Context } from 'hono';
import type { Config, Env } from './config.ts';

export interface Variaveis {
  reqId: string;
  config: Config;
  /** Bytes do corpo já lidos (e limitados) pelo middleware de proteções comuns. */
  corpoBytes: Uint8Array<ArrayBuffer> | undefined;
  /** JSON já interpretado (undefined se o corpo estava vazio ou não é JSON). */
  corpoJson: unknown;
  /** Só em POST /api/fotos: o corpo NÃO é lido no BFF (plano B de D1, prova R4); segue em fluxo para o processador. */
  corpoFluxo: CorpoFluxo | undefined;
}

/** Corpo em fluxo com tamanho declarado. `falha` diz, depois do repasse, se vieram bytes demais ou de menos. */
export interface CorpoFluxo {
  fluxo: ReadableStream<Uint8Array<ArrayBuffer>>;
  tamanho: number;
  falha: () => 'grande' | 'curto' | null;
}
export type Contexto = Context<{ Bindings: Env; Variables: Variaveis }>;

/** Único ponto que decide o IP confiável. Quem chama é o adaptador (Pages: cf-connecting-ip; Node: socket). */
export type IpConfiavel = (c: Contexto) => string | null;

/** Mecanismo real de sessão é do L2B1; aqui só o contrato que o middleware de CSRF usa. */
export type ResolvedorSessao = (c: Contexto) => Promise<{ token: string } | null> | { token: string } | null;

/** Valor único de chamada interna (plano 10, A64/A65). Em L1g só existe em memória, para teste. */
export interface ArmazemNonces {
  /** true se o valor foi gravado agora; false se já tinha sido usado. */
  usar(nonce: string, expiraEmMs: number): Promise<boolean> | boolean;
}
