/**
 * Restauração pelo CTO, com a chave privada offline (plano 12, "Restauração"). Só no PC, só num banco local NOVO (balcao_teste_*),
 * nunca sobre produção. A chave é pedida sem eco num terminal interativo (nunca parâmetro, arquivo, variável ou pipe).
 *
 *   npm run backup:restaurar -- --dump <dump-....age> --diario <diario-....age>
 *
 * Passos: decifra; cria banco novo com as migrações deste commit; carrega os dados e confere contagens, hashes e FKs contra o
 * retrato gravado no próprio backup; aplica o diário mais recente (recria as linhas em supressao e reapaga o que ele manda);
 * revoga sessões, desliga canais e marca restaurado=true (nenhum job roda até interno.restauracao_liberar()). O banco fica para conferência.
 */
import fs from 'node:fs';
import { CODIGO_SAIDA_RECUSA, ErroRecusa, exigirAmbienteSeguro } from '../../scripts/lib/guarda.ts';

try {
  exigirAmbienteSeguro();
} catch (e) {
  console.error((e as Error).message);
  process.exit(CODIGO_SAIDA_RECUSA);
}

const { lerSenhaOculta } = await import('../../scripts/lib/remoto.ts');
const { decifrar } = await import('./cifra.ts');
const { desempacotar } = await import('./pacote.ts');
const { aplicarDiario, lerDiario } = await import('./diario.ts');
const { adminLocal, restaurarEmBancoNovo } = await import('./banco-local.ts');
const { ErroBackup, clientePg } = await import('./dump.ts');

function opcao(nome: string): string {
  const a = process.argv.slice(2);
  const i = a.indexOf(nome);
  const v = i >= 0 ? a[i + 1] : undefined;
  if (!v || !fs.existsSync(v)) throw new ErroRecusa(`informe ${nome} <arquivo existente>.`);
  return v;
}

try {
  const arqDump = opcao('--dump');
  const arqDiario = opcao('--diario');
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) throw new ErroRecusa('a restauração só roda num terminal interativo.');
  const chave = await lerSenhaOculta(process.stdin, process.stdout, 'Chave privada do backup (AGE-SECRET-KEY-1..., não aparece na tela): ');
  if (!/^AGE-SECRET-KEY-(PQ-)?1[0-9A-Z]{40,4000}$/.test(chave)) throw new ErroRecusa('isso não parece uma chave privada do age.');
  const pacote = desempacotar(await decifrar(new Uint8Array(fs.readFileSync(arqDump)), chave));
  const diario = lerDiario(await decifrar(new Uint8Array(fs.readFileSync(arqDiario)), chave));
  console.log('Decifrado. Restaurando num banco local novo e conferindo contagens, hashes e chaves estrangeiras...');
  const { banco } = await restaurarEmBancoNovo(pacote.dump, pacote.retrato, { manter: true });
  const cli = clientePg(adminLocal(banco));
  await cli.connect();
  try {
    const r = await aplicarDiario(cli, diario.linhas);
    console.log(`Restaurado e conferido no banco local ${banco}. Diário de ${diario.gerado_em} aplicado:`);
    for (const [k, v] of Object.entries(r)) console.log(`  ${k}: ${v}`);
    console.log('Jobs parados (restaurado=true). Conferir fotos e amostras; só então liberar com interno.restauracao_liberar().');
  } finally {
    await cli.end().catch(() => undefined);
  }
} catch (e) {
  console.error(e instanceof ErroRecusa ? e.message : e instanceof ErroBackup ? `ERRO: ${e.codigo}` : 'ERRO: a restauração falhou (nada foi alterado fora do banco local novo).');
  process.exit(e instanceof ErroRecusa ? CODIGO_SAIDA_RECUSA : 1);
}
