import { parar } from './lib/servidor.ts';

try {
  const r = await parar(undefined, (m) => console.log(m));
  (r.codigo === 0 ? console.log : console.error)(r.mensagem);
  process.exit(r.codigo);
} catch (e) {
  console.error(`ERRO: ${(e as Error).message}`);
  process.exit(1);
}
