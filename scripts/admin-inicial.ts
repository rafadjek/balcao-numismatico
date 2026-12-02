import readline from 'node:readline';
import { CODIGO_SAIDA_RECUSA, ErroRecusa, exigirAmbienteSeguro } from './lib/guarda.ts';

/**
 * Cria o PRIMEIRO administrador (L4B1). Só roda no PC, no banco local de teste (nesta fase não existe modo remoto), com a
 * credencial de migração, e só depois de a pessoa digitar a confirmação. Não existe rota para isto.
 * Uso: node scripts/admin-inicial.ts --banco <balcao_teste_...> --conta <uuid da conta já criada e ativa>
 */
const CONFIRMACAO = 'CRIAR_ADMIN_INICIAL';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

try {
  exigirAmbienteSeguro();
} catch (e) {
  console.error((e as Error).message);
  process.exit(CODIGO_SAIDA_RECUSA);
}

function lerArgs(args: string[]): { banco: string; conta: string } {
  let banco = '';
  let conta = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === '--banco' && args[i + 1] !== undefined) banco = args[++i] as string;
    else if (a === '--conta' && args[i + 1] !== undefined) conta = args[++i] as string;
    else throw new ErroRecusa('opção não aceita. Só existem --banco e --conta (o modo remoto é de outra fase).');
  }
  if (!UUID.test(conta)) throw new ErroRecusa('informe --conta com o UUID da conta.');
  return { banco, conta: conta.toLowerCase() };
}

function perguntar(texto: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
    process.stdout.write(texto);
    let feito = false;
    rl.once('line', (l) => { feito = true; rl.close(); resolve(l.trim()); });
    rl.once('close', () => { if (!feito) resolve(''); });
  });
}

try {
  const { abrirMigrador, exigirBancoDeTeste } = await import('./migrar-ambiente.ts');
  const { banco, conta } = lerArgs(process.argv.slice(2));
  exigirBancoDeTeste(banco);
  const resposta = await perguntar(`Isto concede o papel admin à conta ${conta} em ${banco}. Digite ${CONFIRMACAO} para confirmar: `);
  if (resposta !== CONFIRMACAO) throw new ErroRecusa('confirmação não confere; nada foi feito.');
  const c = abrirMigrador(banco);
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query('GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE');
    await c.query('SET LOCAL ROLE balcao_app');
    const r = (await c.query<{ r: { status: number; corpo: { codigo?: string } } }>('SELECT interno.admin_inicial($1::uuid, $2) AS r', [conta, CONFIRMACAO])).rows[0]?.r;
    await c.query('RESET ROLE');
    await c.query(`REVOKE balcao_app FROM CURRENT_USER GRANTED BY CURRENT_USER`);
    if (r?.status !== 201) {
      await c.query('ROLLBACK');
      throw new ErroRecusa(`não criado (${r?.corpo.codigo ?? 'erro'}).`);
    }
    await c.query('COMMIT');
    console.log('Administrador inicial criado.');
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    await c.end().catch(() => {});
  }
} catch (e) {
  if (e instanceof ErroRecusa) {
    console.error(e.message);
    process.exit(CODIGO_SAIDA_RECUSA);
  }
  const code = (e as { code?: unknown }).code;
  console.error(`ERRO: falha${typeof code === 'string' && /^[0-9A-Z]{4,5}$/.test(code) ? ` (código ${code})` : ''}.`);
  process.exit(1);
}
