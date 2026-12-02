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
    else throw new ErroRecusa(`opção não aceita neste lote: ${/^--?[a-z-]{1,20}$/i.test(a) ? a.split('=')[0] : '(fora do padrão)'}. Só existe --banco (o modo remoto é do L7).`);
  }
  return banco;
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
