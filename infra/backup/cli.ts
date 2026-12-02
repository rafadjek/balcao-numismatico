/**
 * Executor do backup no GitHub Actions (workflow backup.yml, ambiente `backup`, ramo `producao`) e o envio manual de emergência
 * do diário (`npm run diario:exportar`, plano 12: só a partir de 72 h de atraso, pelo CTO).
 *
 *   node infra/backup/cli.ts backup  --modos diario,completo,limpeza --alvo <remoto:pasta>   (só dentro do Actions)
 *   node infra/backup/cli.ts prazos                                                          (job separado; falha de propósito a 14 dias)
 *   node infra/backup/cli.ts diario-manual --alvo <remoto:pasta> --rclone-config <arquivo>   (PC do CTO, terminal interativo)
 *
 * Segredos (Actions): BACKUP_DATABASE_URL, SUPABASE_CA_CERT, BACKUP_HMAC, BFF_URL, RCLONE_CONFIG, AGE_DESTINATARIO_PUBLICO.
 * São lidos UMA vez e apagados do ambiente do processo antes de qualquer outra coisa; nenhum valor vai para o log (só etapa e sucesso).
 * Variáveis PG* da imagem do runner (Postgres pré-instalado do Windows) também saem: o banco local da conferência é o nosso.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DESTINATARIO } from './cifra.ts';
import { DestinoRclone } from './destino.ts';
import { ErroBackup, clientePg, retratoEDump } from './dump.ts';
import { executarDiario, executarModos } from './executar.ts';
import { criarFonteBff } from './fonte.ts';
import { avaliarPrazos } from './prazos.ts';
import { SEGREDOS, conexaoDaUrl, tirarSegredos, type Segredos } from './segredos.ts';

function opcao(args: string[], nome: string): string | undefined {
  const i = args.indexOf(nome);
  return i >= 0 ? args[i + 1] : undefined;
}

const log = (etapa: string, ok: boolean, detalhe?: string): void => {
  console.log(`${ok ? 'ok   ' : 'FALHA'} ${etapa}${!ok && detalhe && /^[A-Z_]{2,40}$/.test(detalhe) ? ` (${detalhe})` : ''}`);
};

function arquivoTemporario(nome: string, conteudo: string): { arq: string; apagar: () => void } {
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'balcao-'));
  const arq = path.join(dir, nome);
  fs.writeFileSync(arq, conteudo, { mode: 0o600 });
  return { arq, apagar: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function backup(args: string[], s: Segredos): Promise<number> {
  if (process.env.GITHUB_ACTIONS !== 'true') throw new ErroBackup('SO_NO_ACTIONS');
  const faltam = SEGREDOS.filter((k) => !s[k]);
  if (faltam.length) throw new ErroBackup('SEGREDOS_AUSENTES', faltam.join(','));
  const modos = (opcao(args, '--modos') ?? '').split(',').filter(Boolean);
  if (!modos.length || modos.some((m) => !['diario', 'completo', 'limpeza'].includes(m))) throw new ErroBackup('MODOS_INVALIDOS');
  const alvo = opcao(args, '--alvo') ?? '';
  if (!DESTINATARIO.test(s.AGE_DESTINATARIO_PUBLICO as string)) throw new ErroBackup('DESTINATARIO_INVALIDO');
  const ca = arquivoTemporario('raiz.pem', s.SUPABASE_CA_CERT as string);
  const rc = arquivoTemporario('rclone.conf', s.RCLONE_CONFIG as string);
  const { iniciar, parar } = await import('../../scripts/lib/servidor.ts');
  const { caminhos } = await import('../../scripts/lib/caminhos.ts');
  const { restaurarEmBancoNovo } = await import('./banco-local.ts');
  const base = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'balcao-pg-'));
  const c = caminhos(base);
  try {
    const conexao = conexaoDaUrl(s.BACKUP_DATABASE_URL as string, ca.arq);
    await iniciar(c, () => undefined);
    log('banco local de conferência iniciado', true);
    const r = await executarModos(modos as Array<'diario' | 'completo' | 'limpeza'>, {
      fonte: criarFonteBff({ url: s.BFF_URL as string, chave: s.BACKUP_HMAC as string }),
      destino: new DestinoRclone(alvo, rc.arq),
      publica: s.AGE_DESTINATARIO_PUBLICO as string,
      agora: () => new Date(),
      log,
      dump: () => retratoEDump(conexao),
      verificarRestauracao: async (dump, retrato) => { await restaurarEmBancoNovo(dump, retrato, { manter: false, c }); },
      fotosAtivas: async () => {
        const cli = clientePg(conexao);
        try {
          await cli.connect();
          return (await cli.query<{ id: string }>(`SELECT id::text FROM balcao.foto WHERE estado IN ('privada','vinculada') ORDER BY id`)).rows.map((x) => x.id);
        } finally {
          await cli.end().catch(() => undefined);
        }
      },
    });
    return Object.values(r).every((x) => x.ok) ? 0 : 1;
  } finally {
    await parar(c, () => undefined).catch(() => undefined);
    fs.rmSync(base, { recursive: true, force: true });
    ca.apagar();
    rc.apagar();
  }
}

async function prazos(s: Segredos): Promise<number> {
  if (!s.BACKUP_DATABASE_URL || !s.SUPABASE_CA_CERT) throw new ErroBackup('SEGREDOS_AUSENTES');
  const ca = arquivoTemporario('raiz.pem', s.SUPABASE_CA_CERT);
  const cli = clientePg(conexaoDaUrl(s.BACKUP_DATABASE_URL, ca.arq));
  try {
    await cli.connect();
    const o = (await cli.query<{ a: Date | null; b: Date | null }>('SELECT prazo_oauth_drive AS a, prazo_token_disparo AS b FROM balcao.operacao WHERE id')).rows[0];
    const r = avaliarPrazos({ oauth_drive: o?.a ?? null, disparo: o?.b ?? null }, new Date());
    for (const l of r.linhas) console.log(l);
    return r.falhou ? 1 : 0;
  } finally {
    await cli.end().catch(() => undefined);
    ca.apagar();
  }
}

/** Emergência de 72 h (plano 12): o CTO, no PC, envia o diário com a mesma cifra e a mesma conferência remota. */
async function diarioManual(args: string[]): Promise<number> {
  const { lerSenhaOculta } = await import('../../scripts/lib/remoto.ts');
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) throw new ErroBackup('TERMINAL_OBRIGATORIO');
  const alvo = opcao(args, '--alvo') ?? '';
  const config = opcao(args, '--rclone-config') ?? '';
  const bff = opcao(args, '--bff') ?? '';
  const publica = opcao(args, '--destinatario') ?? '';
  if (!fs.existsSync(config) || !DESTINATARIO.test(publica)) throw new ErroBackup('PARAMETROS_INVALIDOS');
  const chave = await lerSenhaOculta(process.stdin, process.stdout, 'BACKUP_HMAC (não aparece na tela): ');
  const r = await executarDiario({ fonte: criarFonteBff({ url: bff, chave }), destino: new DestinoRclone(alvo, config), publica, agora: () => new Date(), log });
  return r.ok ? 0 : 1;
}

const [comando, ...resto] = process.argv.slice(2);
const segredos = tirarSegredos();
try {
  const codigo = comando === 'backup' ? await backup(resto, segredos)
    : comando === 'prazos' ? await prazos(segredos)
      : comando === 'diario-manual' ? await diarioManual(resto)
        : (console.error('uso: cli.ts <backup|prazos|diario-manual> ...'), 2);
  process.exit(codigo);
} catch (e) {
  log(comando ?? 'backup', false, e instanceof ErroBackup ? e.codigo : 'FALHA');
  process.exit(1);
}
