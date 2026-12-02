import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAPEIS_BALCAO } from '../../../scripts/migrar-ambiente.ts';
import { DIR_MIGRACOES, checksum, executar, lerMigracoes } from '../../../scripts/migrar-nucleo.ts';
import {
  PAPEIS_APP, PAPEIS_SUPABASE, TABELAS_LEGADO, blobGit, comoLogin, comoPapel, conectarAdmin, conectarMigrador, descartarBancos,
  hashesLegado, instantaneo, novoBanco, rodarScript, semearLegado, sqlLegado, violacoes, violacoesLegado,
} from './suporte.ts';

let adm: pg.Client;
let m: pg.Client;
let banco = '';
const base: {
  papeisPreexistentes: string[];
  legado: Record<string, { n: number; h: string }>;
  anonLe: boolean;
  authIns: boolean;
  srvLe: boolean;
  defaultsAbertos: { anon: boolean; authenticated: boolean; service_role: boolean };
  violLegadoAntes: string[];
  catalogoAntes: Record<string, unknown>;
} = {} as never;

beforeAll(async () => {
  banco = await novoBanco(); // banco NOVO só deste arquivo (a ordem dos arquivos não importa)
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  base.papeisPreexistentes = (await adm.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname = ANY($1)`, [PAPEIS_BALCAO])).rows.map((r) => r.rolname);
  // legado fictício = 001/002 congeladas aplicadas pelo papel de migração, com as permissões padrão INSEGURAS do Supabase imitado
  await semearLegado(m);
  base.legado = await hashesLegado(adm);
  base.anonLe = (await comoPapel(adm, 'anon', 'SELECT count(*) FROM public.vendedores')).ok;
  base.authIns = (await comoPapel(adm, 'authenticated', "INSERT INTO public.radar_alertas (usuario_telefone, tipo_alerta) VALUES ('+5500', 'peca_especifica')")).ok;
  base.srvLe = (await comoPapel(adm, 'service_role', 'SELECT count(*) FROM public.anuncios')).ok;
  await m.query('BEGIN');
  await m.query('CREATE TABLE public.sonda_t (i int)');
  await m.query('CREATE FUNCTION public.sonda_f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$');
  const s = (await m.query<{ a: boolean; b: boolean; c: boolean }>(
    `SELECT has_table_privilege('anon','public.sonda_t','SELECT') AS a, has_table_privilege('authenticated','public.sonda_t','DELETE') AS b,
            has_function_privilege('service_role','public.sonda_f()','EXECUTE') AS c`)).rows[0];
  await m.query('ROLLBACK');
  base.defaultsAbertos = { anon: s?.a === true, authenticated: s?.b === true, service_role: s?.c === true };
  base.violLegadoAntes = await violacoesLegado(adm);
  // migração real, pelo executor, com o papel de migração (sem superusuário)
  const quem = (await m.query<{ u: string; su: boolean }>('SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su')).rows[0];
  expect(quem).toEqual({ u: 'balcao_migrador', su: false });
  const r = await executar(m);
  expect(r.aplicadas[0]).toMatch(/^0100_/);
  base.catalogoAntes = await instantaneo(adm);
});

afterAll(async () => {
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('linha de base: o ambiente imita o Supabase e é INSEGURO antes da 0100', () => {
  it('anon, authenticated e service_role acessavam o legado e os objetos novos nasciam abertos', () => {
    expect(base.anonLe).toBe(true);
    expect(base.authIns).toBe(true);
    expect(base.srvLe).toBe(true);
    expect(base.defaultsAbertos).toEqual({ anon: true, authenticated: true, service_role: true });
    expect(base.violLegadoAntes.length).toBeGreaterThan(20);
    expect(Object.values(base.legado).reduce((s, x) => s + x.n, 0)).toBeGreaterThanOrEqual(7);
  });
});

describe('papéis, ACL e donos', () => {
  it('os 5 papéis: sem superusuário/CREATEROLE/BYPASSRLS, só balcao_backup com LOGIN, nenhum com senha definida no SQL', async () => {
    const r = (await adm.query<Record<string, unknown>>(
      `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication, rolinherit, rolcanlogin, rolpassword IS NULL AS sem_senha
         FROM pg_authid WHERE rolname = ANY($1) ORDER BY 1`, [PAPEIS_BALCAO])).rows;
    expect(r.map((x) => x.rolname)).toEqual([...PAPEIS_BALCAO].sort());
    for (const x of r) {
      expect([x.rolsuper, x.rolcreaterole, x.rolcreatedb, x.rolbypassrls, x.rolreplication, x.rolinherit]).toEqual([false, false, false, false, false, false]);
      expect(x.rolcanlogin).toBe(x.rolname === 'balcao_backup');
      expect(x.sem_senha).toBe(true);
    }
    const sql = fs.readFileSync(path.join(DIR_MIGRACOES, lerMigracoes()[0]?.nome ?? ''), 'utf8');
    expect(sql).not.toMatch(/PASSWORD/i);
    // o papel de migração é o que o plano exige: LOGIN + CREATEROLE, sem superusuário
    const mg = (await adm.query('SELECT rolsuper, rolcreaterole, rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname = $1', ['balcao_migrador'])).rows[0];
    expect(mg).toEqual({ rolsuper: false, rolcreaterole: true, rolcanlogin: true, rolbypassrls: false });
  });

  it('matriz completa de ACL, donos, schemas, RLS e ACL padrão: zero violações (legado fechado incluído)', async () => {
    expect(await violacoes(adm)).toEqual([]);
    expect(await violacoesLegado(adm)).toEqual([]);
    const donos = (await adm.query<{ s: string; d: string }>(`SELECT nspname AS s, pg_get_userbyid(nspowner) AS d FROM pg_namespace WHERE nspname IN ('balcao','interno','api') ORDER BY 1`)).rows;
    expect(donos).toEqual([{ s: 'api', d: 'balcao_migrador' }, { s: 'balcao', d: 'balcao_migrador' }, { s: 'interno', d: 'balcao_migrador' }]);
    const hist = (await adm.query<{ d: string; rls: boolean; acl: string | null }>(
      `SELECT pg_get_userbyid(relowner) AS d, relrowsecurity AS rls, relacl::text AS acl FROM pg_class WHERE oid = 'interno.historico_migracao'::regclass`)).rows[0];
    expect(hist?.d).toBe('balcao_migrador');
    expect(hist?.rls).toBe(true);
    expect(hist?.acl === null || hist?.acl === undefined || /^\{balcao_migrador=[a-zA-Z*]+\/balcao_migrador\}$/.test(hist?.acl ?? '')).toBe(true);
  });

  it('service_role: só USAGE em api (sem tabelas, sem funções); anon e authenticated: nada do projeto', async () => {
    const q = async (p: string) => (await adm.query<{ r: string; s: string; u: boolean; c: boolean }>(
      `SELECT $1::text AS r, n.nspname AS s, has_schema_privilege($1, n.oid, 'USAGE') AS u, has_schema_privilege($1, n.oid, 'CREATE') AS c
         FROM pg_namespace n WHERE n.nspname IN ('balcao','interno','api') ORDER BY 2`, [p])).rows;
    expect((await q('service_role')).map((x) => [x.s, x.u, x.c])).toEqual([['api', true, false], ['balcao', false, false], ['interno', false, false]]);
    for (const p of ['anon', 'authenticated']) expect((await q(p)).every((x) => !x.u && !x.c)).toBe(true);
    // na prática (SET ROLE real): negado com 42501
    for (const p of PAPEIS_SUPABASE) {
      for (const sql of ['SELECT 1 FROM interno.historico_migracao', 'CREATE TABLE api.x (i int)', 'CREATE TABLE balcao.x (i int)', 'SELECT 1 FROM public.vendedores',
        "INSERT INTO public.vendedores (telefone_e164) VALUES ('+55')", 'UPDATE public.anuncios SET titulo = titulo', 'DELETE FROM public.radar_alertas', 'TRUNCATE public.sessoes_whatsapp', 'SELECT nextval(\'public.seq_codigo_anuncio\')']) {
        const r = await comoPapel(adm, p, sql);
        expect({ p, sql, ok: r.ok, code: r.code }).toEqual({ p, sql, ok: false, code: '42501' });
      }
    }
    const cr = await comoPapel(adm, 'service_role', 'CREATE TABLE api.y (i int)');
    expect(cr.code).toBe('42501'); // USAGE sem CREATE
    const res = (await adm.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace, aclexplode(c.relacl) a
      WHERE s.nspname IN ('balcao','interno','api') AND a.grantee = 'service_role'::regrole`)).rows[0]?.n;
    expect(res).toBe(0);
  });

  it('nenhum papel da aplicação consegue SET ROLE para outro; nenhum SET/INHERIT temporário sobra', async () => {
    const sobra = (await adm.query(`SELECT 1 FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid WHERE r.rolname LIKE 'balcao\\_%' AND (a.set_option OR a.inherit_option)`)).rowCount;
    expect(sobra).toBe(0);
    const alvos = [...PAPEIS_APP, 'balcao_migrador', 'balcao_admin', 'authenticator'];
    let tentativas = 0;
    // Conexão REAL de cada papel (LOGIN e senha só durante o teste, depois revertidos): um superusuário
    // com SET SESSION AUTHORIZATION ainda poderia tudo, então só login de verdade prova a barreira.
    for (const de of PAPEIS_APP) {
      await comoLogin(adm, banco, de, async (c) => {
        for (const para of alvos) {
          if (de === para) continue;
          tentativas++;
          await expect(c.query(`SET ROLE ${c.escapeIdentifier(para)}`)).rejects.toMatchObject({ code: '42501' });
        }
        await expect(c.query('SET SESSION AUTHORIZATION balcao_admin')).rejects.toMatchObject({ code: '42501' });
      });
    }
    expect(tentativas).toBe(PAPEIS_APP.length * (alvos.length - 1));
    // o papel de migração também não vira nenhum dos cinco (SET foi retirado)...
    for (const alvo of PAPEIS_BALCAO) {
      await m.query('BEGIN');
      await expect(m.query(`SET LOCAL ROLE ${alvo}`)).rejects.toMatchObject({ code: '42501' });
      await m.query('ROLLBACK');
    }
    // ...e authenticator (a conexão do PostgREST) só chega a anon/authenticated/service_role, nunca aos balcao_*
    for (const alvo of PAPEIS_BALCAO) {
      await adm.query('BEGIN');
      await adm.query('SET LOCAL SESSION AUTHORIZATION authenticator');
      await expect(adm.query(`SET ROLE ${alvo}`)).rejects.toMatchObject({ code: '42501' });
      await adm.query('ROLLBACK');
    }
    await adm.query('BEGIN');
    await adm.query('SET LOCAL SESSION AUTHORIZATION authenticator');
    await adm.query('SET ROLE service_role');
    await adm.query('ROLLBACK');
  });

  it('RISCO CONHECIDO (não resolvido): o papel de migração mantém ADMIN OPTION sobre os 5 papéis', async () => {
    const adminOpt = (await adm.query<{ papel: string; set_option: boolean; inherit_option: boolean }>(
      `SELECT r.rolname AS papel, a.set_option, a.inherit_option FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member
        WHERE m.rolname = 'balcao_migrador' AND r.rolname LIKE 'balcao\\_%' AND a.admin_option ORDER BY 1`)).rows;
    expect(adminOpt.map((x) => x.papel)).toEqual([...PAPEIS_BALCAO].sort());
    expect(adminOpt.every((x) => !x.set_option && !x.inherit_option)).toBe(true);
    // prova de que o risco é real: com o ADMIN OPTION, o migrador concede SET a si mesmo e assume balcao_auditor (desfeito em seguida)
    await m.query('BEGIN');
    await m.query('GRANT balcao_auditor TO balcao_migrador WITH SET TRUE GRANTED BY balcao_migrador');
    await m.query('SET LOCAL ROLE balcao_auditor');
    expect((await m.query<{ u: string }>('SELECT current_user AS u')).rows[0]?.u).toBe('balcao_auditor');
    await m.query('ROLLBACK');
    console.log(`RISCO CONHECIDO (NAO RESOLVIDO): balcao_migrador mantem ADMIN OPTION sobre ${adminOpt.length} papeis (${adminOpt.map((x) => x.papel).join(', ')}); `
      + 'pode conceder SET a si mesmo e assumir balcao_auditor/balcao_contato. A credencial de migracao vale como administrador (plano, secoes 5 e 14).');
  });
});

describe('objetos criados depois herdam permissões fechadas', () => {
  it('criados pelo papel de migração em balcao, interno, api e public', async () => {
    await m.query('BEGIN');
    try {
      for (const s of ['balcao', 'interno', 'api', 'public']) {
        await m.query(`CREATE TABLE ${s}.t_nova (id int)`);
        await m.query(`CREATE SEQUENCE ${s}.s_nova`);
        await m.query(`CREATE FUNCTION ${s}.f_nova() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$`);
        await m.query(`CREATE TYPE ${s}.e_novo AS ENUM ('a')`);
      }
      const r = (await m.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM (
           SELECT has_table_privilege(p, format('%I.t_nova', s)::regclass, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS x FROM unnest(ARRAY['anon','authenticated','service_role','balcao_app','balcao_leitura']) p, unnest(ARRAY['balcao','interno','api','public']) s
           UNION ALL SELECT has_sequence_privilege(p, format('%I.s_nova', s)::regclass, 'USAGE,SELECT,UPDATE') FROM unnest(ARRAY['anon','authenticated','service_role']) p, unnest(ARRAY['balcao','interno','api','public']) s
           UNION ALL SELECT has_function_privilege(p, format('%I.f_nova()', s)::regprocedure, 'EXECUTE') FROM unnest(ARRAY['anon','authenticated','service_role','balcao_app']) p, unnest(ARRAY['balcao','interno','api','public']) s
           UNION ALL SELECT has_type_privilege(p, format('%I.e_novo', s)::regtype, 'USAGE') FROM unnest(ARRAY['anon','authenticated','service_role','balcao_app']) p, unnest(ARRAY['balcao','interno','api','public']) s
         ) q WHERE x`)).rows[0]?.n;
      expect(r).toBe(0);
      const pub = (await m.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
          WHERE c.relname IN ('t_nova','s_nova') AND a.grantee = 0`)).rows[0]?.n;
      expect(pub).toBe(0);
      const pf = (await m.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc p, aclexplode(p.proacl) a WHERE p.proname = 'f_nova' AND a.grantee = 0`)).rows[0]?.n;
      expect(pf).toBe(0);
    } finally {
      await m.query('ROLLBACK');
    }
  });

  it('criados por cada papel dono (balcao_leitura/app/contato/auditor) nascem fechados', async () => {
    for (const dono of ['balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor']) {
      await adm.query('BEGIN');
      try {
        await adm.query('GRANT CREATE ON SCHEMA balcao, interno, api, public TO ' + dono);
        await adm.query(`SET LOCAL ROLE ${dono}`);
        await adm.query('CREATE TABLE api.t_dono (id int)');
        await adm.query('CREATE SEQUENCE api.s_dono');
        await adm.query('CREATE FUNCTION api.f_dono() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$');
        await adm.query('CREATE TABLE public.t_dono (id int)');
        await adm.query('RESET ROLE');
        const r = (await adm.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM (
             SELECT has_table_privilege(p, t::regclass, 'SELECT,INSERT,UPDATE,DELETE') AS x FROM unnest(ARRAY['anon','authenticated','service_role']) p, unnest(ARRAY['api.t_dono','public.t_dono']) t
             UNION ALL SELECT has_sequence_privilege(p, 'api.s_dono', 'USAGE') FROM unnest(ARRAY['anon','authenticated','service_role']) p
             UNION ALL SELECT has_function_privilege(p, 'api.f_dono()', 'EXECUTE') FROM unnest(ARRAY['anon','authenticated','service_role']) p
           ) q WHERE x`)).rows[0]?.n;
        expect({ dono, n: r }).toEqual({ dono, n: 0 });
        const pub = (await adm.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc p, aclexplode(p.proacl) a WHERE p.proname = 'f_dono' AND a.grantee = 0`)).rows[0]?.n;
        expect(pub).toBe(0);
      } finally {
        await adm.query('ROLLBACK');
      }
    }
  });

  it('NEGATIVO: a verificação acusa acesso indevido (concede, confere e desfaz)', async () => {
    await adm.query('BEGIN');
    try {
      await adm.query('GRANT SELECT ON public.vendedores TO anon');
      await adm.query('GRANT USAGE ON SCHEMA balcao TO authenticated');
      await adm.query('GRANT EXECUTE ON FUNCTION public.fn_anuncios_tsv_update() TO PUBLIC');
      expect((await violacoesLegado(adm)).some((x) => x.includes('vendedores') && x.includes('anon'))).toBe(true);
      expect((await violacoes(adm)).some((x) => x.includes('schema balcao') && x.includes('authenticated'))).toBe(true);
    } finally {
      await adm.query('ROLLBACK');
    }
    expect(await violacoes(adm)).toEqual([]);
  });
});

describe('legado da 001/002: mesmas linhas, fechado e arquivos intactos', () => {
  it('contagem e hash de cada tabela iguais antes e depois da 0100; RLS ligada e forçada; 8+ linhas fictícias', async () => {
    const depois = await hashesLegado(adm);
    expect(depois).toEqual(base.legado);
    expect(Object.keys(depois).sort()).toEqual([...TABELAS_LEGADO].sort());
    expect(depois.vendedores?.n).toBe(2);
    // como administrador (ignora RLS) as linhas continuam todas lá; como dono com RLS forçada, não
    expect((await m.query('SELECT 1 FROM public.vendedores')).rowCount).toBe(0);
  });

  it('001 e 002 têm os mesmos hashes do Git e não foram tocadas', () => {
    for (const f of ['001_initial_schema.sql', '002_anuncio_payload.sql']) {
      const { doHead, doDisco } = blobGit(`infra/supabase/migrations/${f}`);
      expect(doDisco).toBe(doHead);
    }
    // o legado do teste só difere no texto enviado ao banco (vector indisponível no embedded-postgres)
    const { s001, vectorSubstituido } = sqlLegado();
    expect(vectorSubstituido).toBe(true);
    expect(s001).not.toMatch(/\bvector\b/);
    const original = fs.readFileSync(path.join(DIR_MIGRACOES, '..', '..', 'supabase', 'migrations', '001_initial_schema.sql'), 'utf8');
    expect(original).toMatch(/CREATE EXTENSION IF NOT EXISTS "vector"/);
  });
});

describe('histórico e reaplicação', () => {
  it('o histórico guarda nome, checksum SHA-256 do conteúdo normalizado, quando e quem', async () => {
    const [arq] = lerMigracoes();
    const h = (await adm.query<{ nome: string; checksum: string; aplicada_por: string; aplicada_em: Date }>('SELECT * FROM interno.historico_migracao')).rows;
    expect(h).toHaveLength(lerMigracoes().length);
    expect(h[0]?.nome).toBe(arq?.nome);
    expect(h[0]?.checksum).toBe(checksum(fs.readFileSync(path.join(DIR_MIGRACOES, arq?.nome ?? ''), 'utf8')));
    expect(h[0]?.aplicada_por).toBe('balcao_migrador');
    expect(h[0]?.aplicada_em).toBeInstanceOf(Date);
  });

  it('reaplicar a 0100 inteira (SQL de novo) e rodar o executor de novo não muda o catálogo nem os dados', async () => {
    // a 0100 volta a fechar o EXECUTE do service_role; as migrações seguintes (0110...) o reabrem na ordem
    const todas = lerMigracoes().map((a) => a.sql);
    for (let i = 0; i < 2; i++) {
      await m.query('BEGIN');
      for (const sql of todas) await m.query(sql);
      await m.query('COMMIT');
      expect(await instantaneo(adm)).toEqual(base.catalogoAntes);
      expect(await violacoes(adm)).toEqual([]);
    }
    const r = await executar(m);
    expect(r.aplicadas).toEqual([]);
    expect(await instantaneo(adm)).toEqual(base.catalogoAntes);
    expect(await hashesLegado(adm)).toEqual(base.legado);
  });

  it('db:migrar (processo real) no banco já migrado não aplica nada e não muda o catálogo', async () => {
    const r = await rodarScript('migrar.ts', ['--banco', banco]);
    expect(r.codigo).toBe(0);
    expect(r.saida).toMatch(/Nada a aplicar/);
    expect(await instantaneo(adm)).toEqual(base.catalogoAntes);
  });

  it('informa os papéis que já existiam antes (ambiente compartilhado com o banco de desenvolvimento)', () => {
    console.log(`papéis balcao_* pré-existentes ao iniciar o teste: ${base.papeisPreexistentes.length === 0 ? 'nenhum (a 0100 os criou)' : base.papeisPreexistentes.join(', ')}`);
    console.log(`legado fictício: vector substituído por bytea no texto enviado (embedded-postgres sem a extensão); 001/002 intactas no disco.`);
    expect(true).toBe(true);
  });
});
