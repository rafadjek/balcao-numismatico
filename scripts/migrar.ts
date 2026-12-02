import { CODIGO_SAIDA_RECUSA, ErroRecusa, exigirAmbienteSeguro } from './lib/guarda.ts';

// A guarda vem primeiro: antes de tocar em disco, rede ou DNS.
try {
  exigirAmbienteSeguro();
} catch (e) {
  console.error((e as Error).message);
  process.exit(CODIGO_SAIDA_RECUSA);
}

/** Única opção aceita: --banco <nome> (padrão balcao_teste_*). Nada altera host, porta, usuário ou URL. */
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

// Modo remoto (L7; usado só no L9, na janela de migração): tudo conferido antes de pedir a senha, que só entra digitada sem eco.
if (process.argv[2] === '--remoto') {
  const { clienteRemoto, codigoSeguro, conferirRemoto, lerParametrosRemotos, lerSenhaOculta } = await import('./lib/remoto.ts');
  const { executar } = await import('./migrar-nucleo.ts');
  let conferido;
  try {
    conferido = conferirRemoto(lerParametrosRemotos(process.argv.slice(3)), { exigirBackup: true });
  } catch (e) {
    console.error(e instanceof ErroRecusa ? e.message : 'RECUSADO: parâmetros inválidos.');
    process.exit(CODIGO_SAIDA_RECUSA);
  }
  console.log(`Projeto ${conferido.p.ref}, commit ${conferido.commit.slice(0, 12)}, backup ${String(conferido.p.backup)}. Conferências feitas.`);
  let senha: string;
  try {
    senha = await lerSenhaOculta(process.stdin, process.stdout);
  } catch (e) {
    console.error(e instanceof ErroRecusa ? e.message : 'RECUSADO.');
    process.exit(CODIGO_SAIDA_RECUSA);
  }
  const c = clienteRemoto(conferido, senha, 'balcao_migrador');
  senha = '';
  const ini = Date.now();
  try {
    await c.connect();
    const r = await executar(c, { remoto: conferido, log: (m) => console.log(m) });
    console.log(`Concluído em ${Date.now() - ini} ms: ${r.aplicadas.length} aplicada(s), ${r.puladas.length} já aplicada(s).`);
    process.exitCode = 0;
  } catch (e) {
    console.error(e instanceof ErroRecusa ? e.message : `ERRO: migração remota interrompida (código ${codigoSeguro(e)}).`);
    process.exitCode = e instanceof ErroRecusa ? CODIGO_SAIDA_RECUSA : 1;
  } finally {
    await c.end().catch(() => {});
  }
  process.exit(process.exitCode ?? 1);
}

try {
  const { BANCO_PADRAO, abrirMigrador, exigirBancoDeTeste, prepararBanco } = await import('./migrar-ambiente.ts');
  const { CODIGO_SAIDA_CHECKSUM, CODIGO_SAIDA_TRAVA, ErroMigracao, executar } = await import('./migrar-nucleo.ts');
  const banco = lerBanco(process.argv.slice(2), BANCO_PADRAO);
  exigirBancoDeTeste(banco);

  const preparo = await prepararBanco(banco);
  if (preparo.bancoCriado) console.log(`Banco local de teste criado: ${banco}`);
  const cliente = abrirMigrador(banco);
  await cliente.connect();
  try {
    const r = await executar(cliente, { log: (m) => console.log(m) });
    console.log(
      r.aplicadas.length === 0
        ? `Nada a aplicar (${r.puladas.length} já aplicada(s)).`
        : `Concluído: ${r.aplicadas.length} aplicada(s), ${r.puladas.length} já aplicada(s).`,
    );
  } catch (e) {
    if (e instanceof ErroMigracao) {
      console.error(`ERRO ${e.codigo}${e.arquivo ? ` em ${e.arquivo}` : ''}${e.sqlstate ? ` (SQLSTATE ${e.sqlstate})` : ''}: ${e.message}`);
      process.exit(e.codigo === 'TRAVA' ? CODIGO_SAIDA_TRAVA : e.codigo === 'CHECKSUM' ? CODIGO_SAIDA_CHECKSUM : e.codigo === 'DESTINO' ? CODIGO_SAIDA_RECUSA : 1);
    }
    throw e;
  } finally {
    await cliente.end().catch(() => {});
  }
} catch (e) {
  if (e instanceof ErroRecusa) {
    console.error(e.message);
    process.exit(CODIGO_SAIDA_RECUSA);
  }
  // Sem mensagem bruta do driver: só o SQLSTATE, se houver.
  const code = (e as { code?: unknown }).code;
  console.error(`ERRO: falha ao migrar${typeof code === 'string' && /^[0-9A-Z]{4,5}$/.test(code) ? ` (código ${code})` : ''}.`);
  process.exit(1);
}
