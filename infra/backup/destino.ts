/**
 * Destino do backup (plano 12). Dois adaptadores com a mesma interface:
 *   - DestinoPasta: pasta local. Serve aos testes (com relógio simulado) e à cópia local `D:\Backups\balcao` (plano 14.3).
 *   - DestinoRclone: Google Drive da conta dedicada, pelo rclone com app OAuth próprio. Só entra em uso depois da R5
 *     (até lá nada é enviado); os comandos e o hash SHA-256 do Drive estão [A CONFIRMAR em R5].
 * Nomes de arquivo são sempre gerados por nós (sem barra, sem ponto inicial); qualquer outro nome é recusado.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './cifra.ts';

export interface ArquivoRemoto {
  nome: string;
  tamanho: number;
  /** Quando o arquivo chegou ao destino (usado na regra das 48 h das fotos). */
  modificado: Date;
}

export interface Destino {
  listar(): Promise<ArquivoRemoto[]>;
  enviar(nome: string, dados: Uint8Array): Promise<void>;
  ler(nome: string): Promise<Uint8Array | null>;
  /** SHA-256 calculado pelo destino (nunca o nosso cálculo local). null = não existe. */
  hash(nome: string): Promise<string | null>;
  /** Apaga sem lixeira. Não falha se já não existe. */
  apagar(nome: string): Promise<void>;
}

export const NOME_ARQUIVO = /^[a-z]+-[A-Za-z0-9_.-]{1,120}$/;
export function exigirNome(nome: string): void {
  if (!NOME_ARQUIVO.test(nome) || nome.includes('..')) throw new Error('nome de arquivo fora do padrão');
}

/** Envia e só considera enviado se o destino devolver o mesmo SHA-256. */
export async function enviarConferido(d: Destino, nome: string, dados: Uint8Array): Promise<string> {
  const esperado = sha256(dados);
  await d.enviar(nome, dados);
  const remoto = await d.hash(nome);
  if (remoto !== esperado) throw new Error('o hash no destino não confere');
  return esperado;
}

export class DestinoPasta implements Destino {
  readonly pasta: string;
  private readonly agora: () => Date;
  constructor(pasta: string, agora: () => Date = () => new Date()) {
    this.pasta = pasta;
    this.agora = agora;
    fs.mkdirSync(pasta, { recursive: true });
  }
  private caminho(nome: string): string {
    exigirNome(nome);
    return path.join(this.pasta, nome);
  }
  async listar(): Promise<ArquivoRemoto[]> {
    return fs.readdirSync(this.pasta).filter((n) => NOME_ARQUIVO.test(n)).sort().map((nome) => {
      const s = fs.statSync(path.join(this.pasta, nome));
      return { nome, tamanho: s.size, modificado: s.mtime };
    });
  }
  async enviar(nome: string, dados: Uint8Array): Promise<void> {
    const arq = this.caminho(nome);
    const tmp = `${arq}.${process.pid}.parcial`;
    fs.writeFileSync(tmp, dados);
    fs.renameSync(tmp, arq);
    const t = this.agora();
    fs.utimesSync(arq, t, t);
  }
  async ler(nome: string): Promise<Uint8Array | null> {
    const arq = this.caminho(nome);
    return fs.existsSync(arq) ? new Uint8Array(fs.readFileSync(arq)) : null;
  }
  async hash(nome: string): Promise<string | null> {
    const b = await this.ler(nome);
    return b ? sha256(b) : null;
  }
  async apagar(nome: string): Promise<void> {
    fs.rmSync(this.caminho(nome), { force: true });
  }
}

/** rclone com destino `remoto:pasta` (ex.: `balcao:backup`). A configuração vem de RCLONE_CONFIG, gravada pelo executor num arquivo temporário. */
export class DestinoRclone implements Destino {
  private readonly alvo: string;
  private readonly binario: string;
  private readonly configArq: string;
  constructor(alvo: string, configArq: string, binario = 'rclone') {
    if (!/^[A-Za-z0-9_-]{1,40}:[A-Za-z0-9_/-]{0,120}$/.test(alvo)) throw new Error('destino rclone inválido');
    this.alvo = alvo.endsWith(':') || alvo.endsWith('/') ? alvo : `${alvo}/`;
    this.configArq = configArq;
    this.binario = binario;
  }
  private rodar(args: string[], entrada?: Uint8Array): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      // Sem -v nem --log: a saída do rclone não vai para o log (só o código de saída).
      const p = spawn(this.binario, ['--config', this.configArq, '--drive-use-trash=false', ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      p.stdout.on('data', (d: Buffer) => out.push(d));
      p.stderr.on('data', () => {});
      p.on('error', () => reject(new Error('rclone indisponível')));
      p.on('close', (c) => (c === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`rclone saiu com código ${c ?? -1}`))));
      if (entrada) p.stdin.end(Buffer.from(entrada));
      else p.stdin.end();
    });
  }
  async listar(): Promise<ArquivoRemoto[]> {
    const j = JSON.parse((await this.rodar(['lsjson', '--files-only', this.alvo])).toString('utf8')) as Array<{ Name: string; Size: number; ModTime: string }>;
    return j.filter((x) => NOME_ARQUIVO.test(x.Name)).map((x) => ({ nome: x.Name, tamanho: x.Size, modificado: new Date(x.ModTime) }));
  }
  async enviar(nome: string, dados: Uint8Array): Promise<void> {
    exigirNome(nome);
    await this.rodar(['rcat', `${this.alvo}${nome}`], dados);
  }
  async ler(nome: string): Promise<Uint8Array | null> {
    exigirNome(nome);
    try {
      return new Uint8Array(await this.rodar(['cat', `${this.alvo}${nome}`]));
    } catch {
      return null;
    }
  }
  async hash(nome: string): Promise<string | null> {
    exigirNome(nome);
    const linha = (await this.rodar(['hashsum', 'sha256', `${this.alvo}`, '--include', nome])).toString('utf8').trim();
    const m = /^([0-9a-f]{64})\s+(.+)$/.exec(linha);
    return m && m[2] === nome ? (m[1] as string) : null;
  }
  async apagar(nome: string): Promise<void> {
    exigirNome(nome);
    try {
      await this.rodar(['deletefile', `${this.alvo}${nome}`]);
    } catch {
      /* conferido em seguida pela listagem */
    }
    if ((await this.listar()).some((a) => a.nome === nome)) throw new Error('o arquivo continua no destino');
  }
}
