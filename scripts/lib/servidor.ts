import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { VARIAVEL_BASE_EFEMERA, binarios, caminhos, mesmoCaminho } from './caminhos.ts';
import type { Binarios, Caminhos } from './caminhos.ts';
import { criarClienteLocal } from './conexao.ts';
import { HOST_LOCAL, USUARIO_ADMIN, garantirSenha, gravarEstado, lerEstado, removerEstado } from './estado.ts';
import type { EstadoServidor } from './estado.ts';
import { ehProcessoRegistrado, esperar, infoProcesso, pidVivo, portaAberta, portaLivre, processosDoExecutavel } from './processo.ts';

type Log = (mensagem: string) => void;

export interface ResultadoIniciar {
  estado: EstadoServidor;
  jaEstavaRodando: boolean;
}

export interface ResultadoParar {
  codigo: number;
  mensagem: string;
}

function dentroDaBase(c: Caminhos, alvo: string): void {
  const rel = path.relative(c.base, path.resolve(alvo));
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('caminho fora da pasta do banco local.');
}

/** Windows: o processo atual tem privilégio de administrador? (`net session` só funciona elevado.) */
function processoElevado(): boolean {
  if (process.platform !== 'win32') return false;
  return spawnSync('net.exe', ['session'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 }).status === 0;
}

/** Ambiente mínimo para os binários do Postgres: nada de PG*, DATABASE_URL etc. */
function ambienteMinimo(bin: Binarios): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ['SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec']) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  env.PATH = `${path.dirname(bin.postgres)};${process.env.SystemRoot ?? 'C:\\Windows'}\\System32`;
  return env;
}

function adquirirTrava(c: Caminhos): () => void {
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      fs.writeFileSync(c.trava, String(process.pid), { flag: 'wx' });
      return () => fs.rmSync(c.trava, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const idade = Date.now() - fs.statSync(c.trava).mtimeMs;
      let dono = 0;
      try {
        dono = Number(fs.readFileSync(c.trava, 'utf8'));
      } catch { /* trava sumiu */ }
      if (idade > 120_000 && !(dono > 0 && pidVivo(dono))) {
        fs.rmSync(c.trava, { force: true });
        continue;
      }
      throw new Error('outro pg:iniciar está em andamento.', { cause: e });
    }
  }
  throw new Error('não foi possível obter a trava de início.');
}

async function aguardarPronto(c: Caminhos, pid: number): Promise<void> {
  const limite = Date.now() + 40_000;
  let ultimo = 'sem resposta';
  while (Date.now() < limite) {
    if (!pidVivo(pid)) throw new Error('o Postgres encerrou durante a partida; veja o log em D:\\Temp\\balcao-pg\\postgres.log.');
    const cli = criarClienteLocal({ caminhos: c });
    try {
      await cli.connect();
      await cli.query('SELECT 1');
      await cli.end();
      return;
    } catch (e) {
      ultimo = (e as { code?: string }).code ?? 'erro de conexão';
      try { await cli.end(); } catch { /* ignora */ }
    }
    await esperar(400);
  }
  throw new Error(`o Postgres não ficou pronto a tempo (${ultimo}).`);
}

function derrubarVerificado(estado: EstadoServidor): void {
  if (ehProcessoRegistrado(infoProcesso(estado.pid), estado.exe, estado.criadoEm)) {
    spawnSync('taskkill.exe', ['/PID', String(estado.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
}

export async function iniciar(c: Caminhos = caminhos(), log: Log = () => {}, bin: Binarios = binarios()): Promise<ResultadoIniciar> {
  dentroDaBase(c, c.dados);
  if (!fs.existsSync(bin.postgres) || !fs.existsSync(bin.initdb)) {
    throw new Error('binários do embedded-postgres não encontrados; rode npm ci --ignore-scripts.');
  }
  fs.mkdirSync(c.base, { recursive: true });
  const liberar = adquirirTrava(c);
  try {
    let estado = lerEstado(c);
    if (estado) {
      if (ehProcessoRegistrado(infoProcesso(estado.pid), estado.exe, estado.criadoEm)) {
        await aguardarPronto(c, estado.pid);
        return { estado, jaEstavaRodando: true };
      }
      log('Registro obsoleto descartado (o PID não é mais o Postgres registrado); nenhum processo foi tocado.');
      removerEstado(c);
      estado = null;
    }

    garantirSenha(c);
    if (!fs.existsSync(path.join(c.dados, 'PG_VERSION'))) {
      log('Criando o cluster de dados (primeira vez)...');
      const r = spawnSync(
        bin.initdb,
        ['-D', c.dados, '-U', USUARIO_ADMIN, `--pwfile=${c.senha}`, '--auth-host=scram-sha-256', '--auth-local=scram-sha-256', '-E', 'UTF8', '--locale=C', '--no-instructions'],
        { env: ambienteMinimo(bin), windowsHide: true, encoding: 'utf8', timeout: 120_000 },
      );
      if (r.status !== 0) throw new Error(`initdb falhou (código ${String(r.status)}).`);
    }

    const porta = await portaLivre(HOST_LOCAL);
    // Windows: um processo `detached` nasce SEM console (DETACHED_PROCESS); aí cada backend do Postgres aloca o seu
    // e o Windows Terminal (terminal padrão) abre uma janela/aba para cada um (centenas de janelas; quedas 0xC000013A).
    // Correção (CTO, 02/12/2026): na rodada de teste efêmera (test:db/test:integracao), o servidor vive só durante a
    // rodada, então NÃO é detached: com windowsHide o cmd.exe recebe UM console sem janela (CREATE_NO_WINDOW) e o
    // postmaster e todos os backends o herdam. O pg:iniciar manual precisa sobreviver ao comando e continua detached.
    const efemero = Boolean(process.env[VARIAVEL_BASE_EFEMERA]);
    const argsPg = `-D "${c.dados}" -p ${porta} -c listen_addresses=${HOST_LOCAL} -c password_encryption=scram-sha-256 -c log_min_messages=log -c logging_collector=on -c log_directory="${c.base}" -c log_filename=postgres.log -c log_rotation_age=0 -c log_rotation_size=0`;
    const pidArq = path.join(c.dados, 'postmaster.pid');
    fs.rmSync(pidArq, { force: true });
    let filho: { pid?: number | undefined };
    if (processoElevado()) {
      // Processo com privilégio de administrador (ex.: runner Windows do GitHub Actions): o postgres.exe se recusa a rodar
      // assim. O pg_ctl cria um token restrito e inicia o postmaster sem os privilégios (caminho oficial no Windows).
      const r = spawnSync(bin.pgCtl, ['start', '-D', c.dados, '-w', '-t', '60', '-l', `${c.log}.stderr`, '-o', argsPg],
        { env: ambienteMinimo(bin), windowsHide: true, encoding: 'utf8', timeout: 90_000 });
      if (r.status !== 0) throw new Error(`pg_ctl start falhou (código ${String(r.status)}).`);
      filho = { pid: 0 };
    } else {
      const f = spawn(
        process.env.ComSpec ?? 'cmd.exe',
        ['/d', '/s', '/c', `""${bin.postgres}" ${argsPg} >> "${c.log}.stderr" 2>&1"`],
        { env: ambienteMinimo(bin), detached: !efemero, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true },
      );
      f.unref();
      filho = f;
    }
    if (filho.pid === undefined) throw new Error('não foi possível iniciar o Postgres.');
    // o PID do postmaster é a 1ª linha do postmaster.pid (o PID do filho direto é o do cmd.exe)
    let pid: number | undefined;
    for (let i = 0; i < 100 && pid === undefined; i++) {
      try {
        const n = Number(fs.readFileSync(pidArq, 'utf8').split(/\r?\n/)[0]);
        if (Number.isInteger(n) && n > 0) pid = n;
      } catch { /* ainda não gravado */ }
      if (pid === undefined) await esperar(100);
    }
    if (pid === undefined) {
      if (filho.pid) spawnSync('taskkill.exe', ['/PID', String(filho.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      throw new Error('não foi possível iniciar o Postgres.');
    }

    let info = infoProcesso(pid);
    for (let i = 0; i < 10 && !info?.criadoEm; i++) {
      await esperar(200);
      info = infoProcesso(pid);
    }
    if (!info?.criadoEm || !info.exe || !mesmoCaminho(info.exe, bin.postgres)) {
      spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      throw new Error('o processo iniciado não é o postgres.exe esperado.');
    }
    estado = {
      versao: 1, pid, porta, host: HOST_LOCAL, exe: bin.postgres, dados: c.dados,
      criadoEm: info.criadoEm, iniciadoEm: new Date().toISOString(), usuario: USUARIO_ADMIN,
    };
    gravarEstado(c, estado);
    try {
      await aguardarPronto(c, pid);
    } catch (e) {
      derrubarVerificado(estado);
      removerEstado(c);
      throw e;
    }
    return { estado, jaEstavaRodando: false };
  } finally {
    liberar();
  }
}

async function aguardarFim(estado: EstadoServidor, limiteMs: number): Promise<boolean> {
  const limite = Date.now() + limiteMs;
  while (Date.now() < limite) {
    if (!pidVivo(estado.pid) && !(await portaAberta(estado.host, estado.porta))) return true;
    await esperar(300);
  }
  return !pidVivo(estado.pid) && !(await portaAberta(estado.host, estado.porta));
}

export async function parar(c: Caminhos = caminhos(), log: Log = () => {}, bin: Binarios = binarios()): Promise<ResultadoParar> {
  const estado = lerEstado(c);
  const restantes = () => processosDoExecutavel(bin.postgres);

  if (!estado) {
    const sobra = restantes();
    return sobra.length === 0
      ? { codigo: 0, mensagem: 'Nenhum banco local registrado nem em execução.' }
      : { codigo: 1, mensagem: `Sem registro, mas há ${sobra.length} processo(s) do Postgres local; não foram encerrados por não estarem registrados.` };
  }

  const info = infoProcesso(estado.pid);
  if (!ehProcessoRegistrado(info, estado.exe, estado.criadoEm)) {
    log(info === null ? 'O PID registrado não existe mais.' : 'O PID registrado pertence a outro processo; ele NÃO será encerrado.');
    removerEstado(c);
    const sobra = restantes();
    if (sobra.length > 0) return { codigo: 1, mensagem: `Registro obsoleto removido, mas restam ${sobra.length} processo(s) do Postgres local não registrados.` };
    if (await portaAberta(estado.host, estado.porta)) return { codigo: 1, mensagem: 'Registro obsoleto removido, mas a porta registrada ainda responde (processo alheio).' };
    return { codigo: 0, mensagem: 'Registro obsoleto removido; nada do banco local em execução.' };
  }

  log(`Encerrando o Postgres local (PID ${estado.pid})...`);
  if (!mesmoCaminho(estado.dados, c.dados)) throw new Error('caminho de dados do registro difere do esperado.');
  try {
    execFileSync(bin.pgCtl, ['stop', '-D', c.dados, '-m', 'fast', '-w', '-t', '60'], {
      env: ambienteMinimo(bin), stdio: 'ignore', windowsHide: true, timeout: 90_000,
    });
  } catch {
    log('pg_ctl não concluiu; encerrando só o PID verificado.');
    derrubarVerificado(estado);
  }
  if (!(await aguardarFim(estado, 30_000))) {
    derrubarVerificado(estado);
    await aguardarFim(estado, 15_000);
  }
  const sobra = restantes();
  if (pidVivo(estado.pid) || sobra.length > 0 || (await portaAberta(estado.host, estado.porta))) {
    return { codigo: 1, mensagem: `O banco local não encerrou por completo (${sobra.length} processo(s) restante(s) ou porta aberta).` };
  }
  removerEstado(c);
  return { codigo: 0, mensagem: 'Banco local encerrado; porta liberada e nenhum processo restante.' };
}
