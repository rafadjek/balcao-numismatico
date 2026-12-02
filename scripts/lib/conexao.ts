import pg from 'pg';
import type { Caminhos } from './caminhos.ts';
import { caminhos } from './caminhos.ts';
import { BANCO_TESTE, validarDestino } from './destino.ts';
import type { RegrasDestino } from './destino.ts';
import { HOST_LOCAL, USUARIO_ADMIN, lerEstado, lerSenha } from './estado.ts';
import { ErroRecusa, VARIAVEL_URL_TESTE, exigirAmbienteSeguro } from './guarda.ts';
import type { Ambiente } from './guarda.ts';

export interface OpcoesCliente {
  env?: Ambiente;
  caminhos?: Caminhos;
  /** URL ou objeto; se omitido, usa o servidor registrado e o banco `banco`. */
  destino?: unknown;
  banco?: string;
  usuario?: string;
  senha?: string;
  regras?: RegrasDestino;
  applicationName?: string;
}

/** Destino vindo de TEST_DATABASE_URL (única URL aceita), ou undefined se a variável não existir. */
export function destinoDeTeste(env: Ambiente = process.env): string | undefined {
  const chave = Object.keys(env).find((k) => k.toUpperCase() === VARIAVEL_URL_TESTE);
  const v = chave === undefined ? undefined : env[chave];
  return v === undefined || v === '' ? undefined : v;
}

/**
 * Único caminho para abrir conexão com o banco local. Toda recusa acontece ANTES de criar o
 * cliente: ambiente proibido, servidor não registrado, destino diferente do registrado.
 * Passa host (IP literal), porta e credenciais explicitamente: nada vem de variáveis PG* nem de DNS.
 */
export function criarClienteLocal(o: OpcoesCliente = {}): pg.Client {
  const env = o.env ?? process.env;
  exigirAmbienteSeguro(env);
  const c = o.caminhos ?? caminhos();
  const estado = lerEstado(c);
  if (!estado) throw new ErroRecusa('nenhum servidor local registrado; rode pg:iniciar.');
  const local = { host: estado.host, porta: estado.porta };

  let usuario = o.usuario ?? USUARIO_ADMIN;
  let senha = o.senha;
  let banco = o.banco ?? 'postgres';
  let applicationName = o.applicationName;
  if (o.destino !== undefined) {
    const d = validarDestino(o.destino, local, o.regras ?? { banco: BANCO_TESTE });
    usuario = d.usuario ?? usuario;
    senha = d.senha ?? senha;
    banco = d.banco ?? banco;
    applicationName = d.applicationName ?? applicationName;
  } else {
    validarDestino({ host: estado.host, port: estado.porta, database: banco }, local, o.regras ?? {});
  }
  if (senha === undefined) senha = lerSenha(c);

  const cliente = new pg.Client({
    host: HOST_LOCAL,
    port: estado.porta,
    user: usuario,
    password: senha,
    database: banco,
    ssl: false,
    application_name: applicationName ?? 'balcao_local',
    connectionTimeoutMillis: 10_000,
  });
  cliente.on('error', () => {});
  return cliente;
}
