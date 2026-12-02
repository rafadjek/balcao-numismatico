import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { caminhos } from './lib/caminhos.ts';
import type { Caminhos } from './lib/caminhos.ts';
import { criarClienteLocal } from './lib/conexao.ts';
import { BANCO_TESTE } from './lib/destino.ts';
import { restringirAoUsuario } from './lib/estado.ts';
import { ErroRecusa } from './lib/guarda.ts';
import { PAPEL_MIGRACAO } from './migrar-nucleo.ts';

/** Banco de desenvolvimento local usado por db:migrar e db:inventario quando não se informa outro. */
export const BANCO_PADRAO = 'balcao_teste_local';
export const PAPEIS_SUPABASE = ['anon', 'authenticated', 'service_role', 'authenticator'] as const;
export const PAPEIS_BALCAO = ['balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor', 'balcao_backup'] as const;
const TRAVA_PREPARO: readonly [number, number] = [1850027, 1];

export function exigirBancoDeTeste(nome: string): void {
  if (typeof nome !== 'string' || !BANCO_TESTE.test(nome)) {
    throw new ErroRecusa('o nome do banco não segue o padrão permitido (balcao_teste_<letras e números>).');
  }
}

/** Senha do papel de migração: arquivo restrito ao usuário, ao lado da senha do admin local. Nunca é impressa. */
export function senhaMigrador(c: Caminhos = caminhos()): string {
  const arquivo = path.join(c.base, 'migrador.txt');
  if (fs.existsSync(arquivo)) {
    const s = fs.readFileSync(arquivo, 'utf8').trim();
    if (s.length >= 16) return s;
  }
  fs.mkdirSync(c.base, { recursive: true });
  const nova = crypto.randomBytes(32).toString('base64url');
  const tmp = `${arquivo}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, '', 'utf8');
  restringirAoUsuario(tmp);
  fs.writeFileSync(tmp, nova, 'utf8');
  try {
    fs.linkSync(tmp, arquivo); // falha se outro processo criou antes: vale o que já existe
  } catch {
    /* já existe */
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return fs.readFileSync(arquivo, 'utf8').trim();
}

/** Admin local (superusuário do cluster de teste), sempre validado contra o servidor registrado. */
export function abrirAdmin(banco = 'postgres', c: Caminhos = caminhos()): pg.Client {
  return criarClienteLocal({ caminhos: c, banco, applicationName: 'balcao_admin_local' });
}

export function abrirMigrador(banco: string, c: Caminhos = caminhos()): pg.Client {
  exigirBancoDeTeste(banco);
  return criarClienteLocal({
    caminhos: c, banco, usuario: PAPEL_MIGRACAO, senha: senhaMigrador(c), regras: { banco: BANCO_TESTE }, applicationName: 'balcao_migrador',
  });
}

export interface ResultadoPreparo {
  bancoCriado: boolean;
}

/**
 * Prepara o cluster LOCAL de teste imitando o Supabase: papéis anon/authenticated/service_role/authenticator,
 * papel de migração sem superusuário e, se o banco ainda não existir, o banco com as permissões padrão
 * INSEGURAS do Supabase (que a 0100 deve fechar). Nunca mexe em banco que já existe.
 */
export async function prepararBanco(banco: string, c: Caminhos = caminhos()): Promise<ResultadoPreparo> {
  exigirBancoDeTeste(banco);
  const senha = senhaMigrador(c);
  const adm = abrirAdmin('postgres', c);
  await adm.connect();
  let criado = false;
  try {
    await adm.query('SELECT pg_catalog.pg_advisory_lock($1::int, $2::int)', [...TRAVA_PREPARO]);
    await adm.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN NOINHERIT; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN NOINHERIT; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
        CREATE ROLE authenticator LOGIN NOINHERIT;
        GRANT anon, authenticated, service_role TO authenticator;
      END IF;
    END $$`);
    const papel = (await adm.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [PAPEL_MIGRACAO])).rowCount;
    const lit = adm.escapeLiteral(senha);
    await adm.query(
      papel
        ? `ALTER ROLE ${PAPEL_MIGRACAO} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD ${lit}`
        : `CREATE ROLE ${PAPEL_MIGRACAO} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD ${lit}`,
    );
    const db = (await adm.query('SELECT 1 FROM pg_database WHERE datname = $1', [banco])).rowCount;
    if (!db) {
      await adm.query(`CREATE DATABASE ${adm.escapeIdentifier(banco)} OWNER ${PAPEL_MIGRACAO}`);
      criado = true;
    }
  } finally {
    await adm.query('SELECT pg_catalog.pg_advisory_unlock_all()').catch(() => {});
    await adm.end().catch(() => {});
  }
  if (criado) {
    const m = abrirMigrador(banco, c);
    await m.connect();
    try {
      for (const o of ['TABLES', 'SEQUENCES', 'FUNCTIONS']) {
        await m.query(`ALTER DEFAULT PRIVILEGES GRANT ALL ON ${o} TO anon, authenticated, service_role`);
        await m.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ${o} TO anon, authenticated, service_role`);
      }
    } finally {
      await m.end().catch(() => {});
    }
  }
  return { bancoCriado: criado };
}

export async function removerBanco(banco: string, c: Caminhos = caminhos()): Promise<void> {
  exigirBancoDeTeste(banco);
  const adm = abrirAdmin('postgres', c);
  await adm.connect();
  try {
    await adm.query(`DROP DATABASE IF EXISTS ${adm.escapeIdentifier(banco)} WITH (FORCE)`);
  } finally {
    await adm.end().catch(() => {});
  }
}

/**
 * Remove os papéis do cluster de teste só se nenhum banco balcao_teste_* restar (o de desenvolvimento
 * os usa). Cada DROP é tentado separado; dependência remanescente apenas deixa o papel onde está.
 */
export async function limparPapeisSeLivres(c: Caminhos = caminhos()): Promise<string[]> {
  const adm = abrirAdmin('postgres', c);
  await adm.connect();
  const removidos: string[] = [];
  try {
    const bancos = await adm.query(`SELECT 1 FROM pg_database WHERE datname LIKE 'balcao\\_teste\\_%'`);
    if (bancos.rowCount) return removidos;
    for (const r of [...PAPEIS_BALCAO, 'authenticator', 'anon', 'authenticated', 'service_role', PAPEL_MIGRACAO]) {
      try {
        await adm.query(`DROP ROLE IF EXISTS ${adm.escapeIdentifier(r)}`);
        removidos.push(r);
      } catch {
        /* dependência em outro banco: fica */
      }
    }
  } finally {
    await adm.end().catch(() => {});
  }
  return removidos;
}
