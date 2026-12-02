import { CODIGO_SAIDA_RECUSA, ErroRecusa, exigirAmbienteSeguro } from './lib/guarda.ts';

// A guarda vem primeiro: antes de tocar em disco, rede ou DNS.
try {
  exigirAmbienteSeguro();
} catch (e) {
  console.error((e as Error).message);
  process.exit(CODIGO_SAIDA_RECUSA);
}

const { iniciar } = await import('./lib/servidor.ts');
try {
  const { estado, jaEstavaRodando } = await iniciar(undefined, (m) => console.log(m));
  console.log(
    `${jaEstavaRodando ? 'Banco local já estava em execução' : 'Banco local iniciado'}: 127.0.0.1:${estado.porta} (PID ${estado.pid}).`,
  );
} catch (e) {
  console.error(`ERRO: ${(e as Error).message}`);
  process.exit(e instanceof ErroRecusa ? CODIGO_SAIDA_RECUSA : 1);
}
