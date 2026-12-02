import { CODIGO_SAIDA_RECUSA, ErroRecusa, exigirAmbienteSeguro } from './lib/guarda.ts';

try {
  exigirAmbienteSeguro();
} catch (e) {
  console.error((e as Error).message);
  process.exit(CODIGO_SAIDA_RECUSA);
}

function lerBanco(args: string[], padrao: string): string {
  let banco = padrao;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === '--banco' && args[i + 1] !== undefined) banco = args[++i] as string;
    else if (a.startsWith('--banco=')) banco = a.slice('--banco='.length);
    else throw new ErroRecusa(`opção não aceita neste lote: ${/^--?[a-z-]{1,20}$/i.test(a) ? a.split('=')[0] : '(fora do padrão)'}. Só existe --banco (ou --remoto, com os parâmetros do plano 14).`);
  }
  return banco;
}

// Modo remoto (L7; usado só no L9): somente leitura (BEGIN READ ONLY), mesmas conferências do db:migrar, sem exigir backup.
if (process.argv[2] === '--remoto') {
  const { clienteRemoto, codigoSeguro, conferirRemoto, lerParametrosRemotos, lerSenhaOculta } = await import('./lib/remoto.ts');
  const { coletar, formatar } = await import('./inventario-nucleo.ts');
  let conferido;
  try {
    conferido = conferirRemoto(lerParametrosRemotos(process.argv.slice(3)), { exigirBackup: false });
  } catch (e) {
    console.error(e instanceof ErroRecusa ? e.message : 'RECUSADO: parâmetros inválidos.');
    process.exit(CODIGO_SAIDA_RECUSA);
  }
  let senha: string;
  try {
    senha = await lerSenhaOculta(process.stdin, process.stdout);
  } catch (e) {
    console.error(e instanceof ErroRecusa ? e.message : 'RECUSADO.');
    process.exit(CODIGO_SAIDA_RECUSA);
  }
  const c = clienteRemoto(conferido, senha, 'balcao_inventario');
  senha = '';
  try {
    await c.connect();
    for (const linha of formatar(await coletar(c, conferido))) console.log(linha);
    process.exitCode = 0;
  } catch (e) {
    console.error(e instanceof ErroRecusa ? e.message : `ERRO: inventário remoto interrompido (código ${codigoSeguro(e)}).`);
    process.exitCode = e instanceof ErroRecusa ? CODIGO_SAIDA_RECUSA : 1;
  } finally {
    await c.end().catch(() => {});
  }
  process.exit(process.exitCode ?? 1);
}

try {
  const { BANCO_PADRAO, abrirAdmin, exigirBancoDeTeste } = await import('./migrar-ambiente.ts');
  const { coletar, formatar } = await import('./inventario-nucleo.ts');
  const banco = lerBanco(process.argv.slice(2), BANCO_PADRAO);
  exigirBancoDeTeste(banco);
  const c = abrirAdmin(banco);
  await c.connect();
  try {
    for (const linha of formatar(await coletar(c))) console.log(linha);
  } finally {
    await c.end().catch(() => {});
  }
} catch (e) {
  if (e instanceof ErroRecusa) {
    console.error(e.message);
    process.exit(CODIGO_SAIDA_RECUSA);
  }
  const code = (e as { code?: unknown }).code;
  console.error(`ERRO: falha no inventário${typeof code === 'string' && /^[0-9A-Z]{4,5}$/.test(code) ? ` (código ${code})` : ''}.`);
  process.exit(1);
}
