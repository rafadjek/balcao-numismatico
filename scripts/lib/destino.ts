import { ErroRecusa } from './guarda.ts';

/** Servidor local registrado em estado.json: o único destino aceito. */
export interface DestinoLocal {
  host: string;
  porta: number;
}

export interface DestinoValidado {
  host: string;
  porta: number;
  usuario: string | undefined;
  senha: string | undefined;
  banco: string | undefined;
  applicationName: string | undefined;
}

export interface OpcoesDestino {
  host?: unknown;
  port?: unknown;
  user?: unknown;
  password?: unknown;
  database?: unknown;
  application_name?: unknown;
  [chave: string]: unknown;
}

export interface RegrasDestino {
  /** Se informado, o banco do destino é obrigatório e precisa casar. */
  banco?: RegExp;
}

export const BANCO_TESTE = /^balcao_teste_[a-z0-9]{1,32}$/;

const CHAVES_OBJETO = new Set(['host', 'port', 'user', 'password', 'database', 'application_name']);
const PARAMETROS_URL = new Set(['application_name']);
const PORTA_PADRAO = 5432;

// host: qualquer texto sem separadores; só depois é comparado, literalmente, com o servidor registrado.
const URL_RE =
  /^(postgres|postgresql):\/\/(?:([^:@/?#[\]]*)(?::([^@/?#[\]]*))?@)?(\[[^\]]*\]|[^:@/?#[\]]*)(?::(\d{1,5}))?(?:\/([^?#]*))?(?:\?([^#]*))?$/;

function nomeExibivel(chave: string): string {
  return /^[A-Za-z_]{1,30}$/.test(chave) ? chave : '(nome fora do padrão)';
}

function decodificar(texto: string, rotulo: string): string {
  let r: string;
  try {
    r = decodeURIComponent(texto);
  } catch {
    throw new ErroRecusa(`codificação inválida em ${rotulo}.`);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(r)) throw new ErroRecusa(`caracteres de controle em ${rotulo}.`);
  return r;
}

function exigirLocal(host: string, porta: number | undefined, local: DestinoLocal): number {
  if (host !== local.host) {
    throw new ErroRecusa('o host do destino não é o do servidor local registrado.');
  }
  const p = porta ?? PORTA_PADRAO;
  if (p !== local.porta) {
    throw new ErroRecusa('a porta do destino não é a do servidor local registrada.');
  }
  return p;
}

function exigirBanco(banco: string | undefined, regras: RegrasDestino): void {
  if (regras.banco && (banco === undefined || !regras.banco.test(banco))) {
    throw new ErroRecusa('o nome do banco não segue o padrão permitido.');
  }
}

function validarUrl(url: string, local: DestinoLocal, regras: RegrasDestino): DestinoValidado {
  if (url.length > 2048 || /[^\x21-\x7e]/.test(url) || url.includes('\\')) {
    throw new ErroRecusa('a URL de destino contém caracteres não aceitos.');
  }
  const m = URL_RE.exec(url);
  if (!m) throw new ErroRecusa('a URL de destino está fora do formato aceito.');
  const [, , usuarioBruto, senhaBruta, host, portaBruta, bancoBruto, consulta] = m;
  const porta = exigirLocal(host ?? '', portaBruta === undefined ? undefined : Number(portaBruta), local);

  let applicationName: string | undefined;
  if (consulta !== undefined && consulta !== '') {
    for (const par of consulta.split('&')) {
      const igual = par.indexOf('=');
      const chave = decodificar(igual < 0 ? par : par.slice(0, igual), 'um parâmetro').toLowerCase();
      if (!PARAMETROS_URL.has(chave)) {
        throw new ErroRecusa(`parâmetro de URL não permitido: ${nomeExibivel(chave)}.`);
      }
      const valor = decodificar(igual < 0 ? '' : par.slice(igual + 1), 'um parâmetro');
      if (!/^[\w .-]{0,64}$/.test(valor)) throw new ErroRecusa('valor de parâmetro de URL não aceito.');
      applicationName = valor;
    }
  }
  const banco = bancoBruto === undefined || bancoBruto === '' ? undefined : decodificar(bancoBruto, 'o banco');
  exigirBanco(banco, regras);
  return {
    host: local.host,
    porta,
    usuario: usuarioBruto ? decodificar(usuarioBruto, 'o usuário') : undefined,
    senha: senhaBruta ? decodificar(senhaBruta, 'a senha') : undefined,
    banco,
    applicationName,
  };
}

function validarObjeto(o: OpcoesDestino, local: DestinoLocal, regras: RegrasDestino): DestinoValidado {
  for (const chave of Object.keys(o)) {
    if (!CHAVES_OBJETO.has(chave)) {
      throw new ErroRecusa(`opção de conexão não permitida: ${nomeExibivel(chave)}.`);
    }
  }
  const { host, port, user, password, database, application_name: app } = o;
  if (typeof host !== 'string') throw new ErroRecusa('o host do destino é obrigatório e precisa ser texto.');
  let porta: number | undefined;
  if (typeof port === 'number' && Number.isInteger(port)) porta = port;
  else if (typeof port === 'string' && /^\d{1,5}$/.test(port)) porta = Number(port);
  else throw new ErroRecusa('a porta do destino é obrigatória e precisa ser numérica.');
  exigirLocal(host, porta, local);
  for (const [nome, v] of [['user', user], ['password', password], ['database', database], ['application_name', app]] as const) {
    if (v !== undefined && typeof v !== 'string') throw new ErroRecusa(`a opção ${nome} precisa ser texto.`);
  }
  exigirBanco(database as string | undefined, regras);
  return {
    host: local.host,
    porta: local.porta,
    usuario: user as string | undefined,
    senha: password as string | undefined,
    banco: database as string | undefined,
    applicationName: app as string | undefined,
  };
}

/**
 * Aceita só o servidor local registrado: host literal idêntico, porta idêntica, sem socket,
 * sem vários hosts, sem parâmetros que mudem o destino. Não abre conexão nem resolve DNS.
 */
export function validarDestino(
  destino: unknown,
  local: DestinoLocal,
  regras: RegrasDestino = {},
): DestinoValidado {
  if (typeof destino === 'string') return validarUrl(destino, local, regras);
  if (typeof destino === 'object' && destino !== null && !Array.isArray(destino)) {
    return validarObjeto(destino as OpcoesDestino, local, regras);
  }
  throw new ErroRecusa('destino ausente ou de tipo não aceito.');
}
