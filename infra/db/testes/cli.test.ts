import { describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { conectarAdmin, rodarScript } from './suporte.ts';

const SCRIPTS = ['migrar.ts', 'inventario.ts'];

describe('db:migrar e db:inventario recusam tudo que não é o banco local de teste', () => {
  it.each(SCRIPTS)('%s: variáveis de banco/serviço (mesmo vazias) => código 3, sem vazar valor', async (s) => {
    for (const [nome, valor] of [['PGHOST', ''], ['PGPASSWORD', 'SEGREDO_FALSO_abc123'], ['DATABASE_URL', 'postgres://u:SEGREDO_FALSO_abc123@exemplo.invalid/db'],
      ['SUPABASE_URL', ''], ['POSTGRES_PASSWORD', 'x'], ['MIGRACAO_DATABASE_URL', '']] as const) {
      const r = await rodarScript(s, [], { [nome]: valor });
      expect({ nome, codigo: r.codigo }).toEqual({ nome, codigo: 3 });
      expect(r.saida).not.toContain('SEGREDO_FALSO');
      expect(r.saida).toContain(nome);
    }
  });

  it.each(SCRIPTS)('%s: nenhuma opção libera outro host, porta, usuário, URL ou modo remoto', async (s) => {
    for (const args of [['--host', 'exemplo.invalid'], ['--porta', '5432'], ['--url', 'postgres://exemplo.invalid/x'], ['--usuario', 'postgres'], ['--remoto'],
      ['--confirmar', 'abc'], ['--producao'], ['--banco', 'postgres'], ['--banco', 'balcao_teste_x; DROP DATABASE postgres'], ['--banco=BALCAO_TESTE_X'], ['--banco', 'balcao_producao']]) {
      const r = await rodarScript(s, args);
      expect({ args, codigo: r.codigo }).toEqual({ args, codigo: 3 });
    }
  });

  it('executar recusa cliente de outro banco ou superusuário mesmo recebendo a conexão pronta', async () => {
    const c = await conectarAdmin('postgres');
    try {
      await expect(executar(c)).rejects.toMatchObject({ codigo: 'DESTINO' });
    } finally {
      await c.end();
    }
  });
});
