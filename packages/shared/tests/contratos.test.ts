import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ZodType } from 'zod';
import {
  CODIGOS_DOMINIO, CODIGOS_ERRO, CONTRATO_VERSAO, EnvelopeErro, MENSAGEM_REAUTENTICACAO_INCOMPLETA,
  PrecoFormatado, ROTAS_M1, ROTAS_M2_M4, Sessao, errosDaRota, montarErro, statusDaRota, statusDoCodigo,
  CartaoAnuncio, TipoPeca, PerfilPublico, DetalheAnuncioPublico, Suspensao, casarCaminho, type Rota
} from '../src/contratos';
import { validarTransicao } from '../src/dominio';
import { detectarContato } from '../src/texto';
import { formatarPreco } from '../src/formatos';

interface Exemplo { entrada: Record<string, unknown>; status: number; saida?: unknown; codigo?: string }
interface Fixtures { contrato_versao: number; rotas: Record<string, { valido: Exemplo; invalido: Exemplo; alternativas?: Exemplo[]; invalido_extra?: Exemplo[] }> }
const RAIZ = join(__dirname, '..', '..', '..');
const fx: Fixtures = JSON.parse(readFileSync(join(RAIZ, 'tests', 'fixtures', 'contrato', 'm1.json'), 'utf8'));

type Entrada = Record<string, unknown>;
/** Valida as quatro partes da entrada; devolve as que falharam. */
function falhas(r: Rota, e: Entrada): string[] {
  const out: string[] = [];
  const parte = (nome: string, schema: ZodType | undefined, valor: unknown, padrao: unknown) => {
    if (!schema) {
      if (valor !== undefined) out.push(`${nome} não existe na rota`);
      return;
    }
    if (!schema.safeParse(valor ?? padrao).success) out.push(nome);
  };
  parte('corpo', r.entrada.corpo, e.corpo, {});
  parte('query', r.entrada.query, e.query, {});
  parte('params', r.entrada.params, e.params, {});
  parte('cabecalhos', r.entrada.cabecalhos, e.cabecalhos, {});
  return out;
}

/** Injeta um campo extra em cada objeto aninhado (menos mapas livres) e devolve os caminhos. */
const MAPAS_LIVRES = new Set(['campos_dominio', 'antes', 'depois', 'metadados', 'contagens', 'valor']);
function caminhosDeObjeto(v: unknown, caminho: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(v)) return v.flatMap((x, i) => caminhosDeObjeto(x, [...caminho, i]));
  if (v && typeof v === 'object') {
    if (MAPAS_LIVRES.has(String(caminho[caminho.length - 1]))) return [];
    return [caminho, ...Object.entries(v).flatMap(([k, x]) => caminhosDeObjeto(x, [...caminho, k]))];
  }
  return [];
}
function comExtra(raiz: unknown, caminho: (string | number)[]): unknown {
  const copia = structuredClone(raiz) as Record<string | number, unknown>;
  let alvo: Record<string | number, unknown> = copia;
  if (caminho.length === 0) return { ...copia, campo_extra_proibido: 1 };
  for (const p of caminho.slice(0, -1)) alvo = alvo[p] as Record<string | number, unknown>;
  const ultimo = caminho[caminho.length - 1] as string | number;
  alvo[ultimo] = { ...(alvo[ultimo] as object), campo_extra_proibido: 1 };
  return copia;
}

describe('contratos v2: estrutura', () => {
  it('versão 2 e fixtures da mesma versão', () => {
    expect(CONTRATO_VERSAO).toBe(2);
    expect(fx.contrato_versao).toBe(CONTRATO_VERSAO);
  });
  it('rotas do M1 com id único, e cada uma com exemplo válido e inválido', () => {
    const ids = ROTAS_M1.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(77);
    expect(Object.keys(fx.rotas).sort()).toEqual([...ids].sort());
  });
  it('metadados: CSRF só onde altera dado, reautenticação, binário e papéis', () => {
    for (const r of ROTAS_M1) {
      if (r.metodo === 'GET') expect(r.csrf, r.id).toBe('nenhum');
      else if (r.papel === 'I') expect(r.csrf, r.id).toBe('nenhum');
      else expect(r.csrf, r.id).not.toBe('nenhum');
      if (r.papel === 'V' && r.metodo !== 'GET') expect(r.csrf, r.id).toBe('origem');
      expect(Object.keys(r.saidas).length, r.id).toBeGreaterThan(0);
      expect(r.congelavel).toBe(true);
    }
    const reaut = ROTAS_M1.filter((r) => r.reautenticacao).map((r) => r.id);
    expect(reaut).toEqual(expect.arrayContaining(['POST /conta/email', 'PUT /conta/contato', 'POST /conta/exclusao', 'POST /moderacao/contas/:id/dados-contato', 'PUT /admin/papeis/:contaId/:papel']));
    for (const id of reaut) expect(errosDaRota(ROTAS_M1.find((r) => r.id === id)!), id).toContain('REAUTENTICACAO_NECESSARIA');
    expect(ROTAS_M1.find((r) => r.id === 'POST /fotos')!.binario).toBe(true);
    expect(errosDaRota(ROTAS_M1.find((r) => r.id === 'POST /auth/reautenticar')!)).toContain('REAUTENTICACAO_INCOMPLETA');
  });
  it('M2 a M4 são esqueletos não congelados', () => {
    expect(ROTAS_M2_M4.length).toBeGreaterThan(10);
    for (const r of ROTAS_M2_M4) {
      expect(r.congelavel, r.id).toBe(false);
      expect(r.marco).not.toBe('M1');
    }
    const todas = [...ROTAS_M1, ...ROTAS_M2_M4].map((r) => r.id);
    expect(new Set(todas).size).toBe(todas.length);
  });
  it('casarCaminho extrai parâmetros', () => {
    const r = ROTAS_M1.find((x) => x.id === 'GET /anuncios/:codigo')!;
    expect(casarCaminho(r, '/anuncios/NUM-1234')).toEqual({ codigo: 'NUM-1234' });
    expect(casarCaminho(r, '/anuncios')).toBeNull();
  });
});

describe('contratos v2: exemplo válido e inválido de cada rota do M1', () => {
  for (const r of ROTAS_M1) {
    it(r.id, () => {
      const e = fx.rotas[r.id]!;
      expect(falhas(r, e.valido.entrada), 'entrada válida').toEqual([]);
      const saida = r.saidas[e.valido.status];
      expect(saida, 'status da saída declarado').toBeDefined();
      const p = saida!.safeParse(e.valido.saida ?? null);
      expect(p.success, p.success ? '' : JSON.stringify(p.error.issues)).toBe(true);
      expect(falhas(r, e.invalido.entrada).length, 'entrada inválida deve falhar').toBeGreaterThan(0);
      expect(e.invalido.status).toBe(400);
      expect(statusDaRota(r)).toContain(statusDoCodigo('VALIDACAO'));
    });
  }
});

describe('contratos v2: alternativas válidas e inválidas extras das rotas alteradas', () => {
  const comAlt = ROTAS_M1.filter((r) => fx.rotas[r.id]!.alternativas || fx.rotas[r.id]!.invalido_extra);
  it('as rotas alteradas na v2 têm alternativas', () => {
    expect(comAlt.map((r) => r.id).sort()).toEqual(['GET /anuncios', 'POST /auth/confirmar']);
  });
  for (const r of comAlt) {
    it(r.id, () => {
      for (const e of fx.rotas[r.id]!.alternativas ?? []) {
        expect(falhas(r, e.entrada), 'entrada').toEqual([]);
        const p = r.saidas[e.status]!.safeParse(e.saida ?? null);
        expect(p.success, p.success ? '' : JSON.stringify(p.error.issues)).toBe(true);
        for (const c of caminhosDeObjeto(e.saida)) expect(r.saidas[e.status]!.safeParse(comExtra(e.saida, c)).success, `extra em ${c.join('.') || 'raiz'}`).toBe(false);
      }
      for (const e of fx.rotas[r.id]!.invalido_extra ?? []) expect(falhas(r, e.entrada).length).toBeGreaterThan(0);
    });
  }
});

describe('contratos v2: medalha/outro, id no detalhe, filtro por vendedor, troca de e-mail', () => {
  const rota = (id: string) => ROTAS_M1.find((r) => r.id === id)!;
  it('TipoPeca aceita medalha e outro, recusa o resto, em busca, anúncio do dono e catálogo', () => {
    for (const t of ['moeda', 'cedula', 'selo', 'medalha', 'outro']) {
      expect(TipoPeca.safeParse(t).success, t).toBe(true);
      expect(rota('GET /anuncios').entrada.query!.safeParse({ tipo: t }).success, t).toBe(true);
    }
    for (const t of ['outros', 'jeton', '']) expect(TipoPeca.safeParse(t).success, t).toBe(false);
    const base = fx.rotas['POST /meus-anuncios']!.valido.entrada.corpo as Record<string, unknown>;
    for (const t of ['medalha', 'outro']) expect(rota('POST /meus-anuncios').entrada.corpo!.safeParse({ ...base, tipo: t }).success, t).toBe(true);
    const cat = fx.rotas['GET /tipos-peca']!.valido.saida as { tipos: { tipo: string; fotos_minimas: number }[] };
    expect(cat.tipos.map((t) => t.tipo)).toEqual(['moeda', 'medalha', 'outro']);
    expect(cat.tipos.every((t) => t.fotos_minimas === 2)).toBe(true); // R4 + banco 0120: anverso e reverso
  });
  it('detalhe público tem id (UUID) e o cartão da lista continua sem id', () => {
    const det = fx.rotas['GET /anuncios/:codigo']!.valido.saida as Record<string, unknown>;
    expect(DetalheAnuncioPublico.safeParse(det).success).toBe(true);
    const semId = Object.fromEntries(Object.entries(det).filter(([k]) => k !== 'id'));
    expect(DetalheAnuncioPublico.safeParse(semId).success).toBe(false);
    expect(DetalheAnuncioPublico.safeParse({ ...det, id: 'nao-uuid' }).success).toBe(false);
    const item = (fx.rotas['GET /anuncios']!.valido.saida as { itens: object[] }).itens[0]!;
    expect(CartaoAnuncio.safeParse({ ...item, id: det.id }).success).toBe(false);
  });
  it('filtro por vendedor: só UUID, opcional, junto com os demais', () => {
    const q = rota('GET /anuncios').entrada.query!;
    expect(q.safeParse({ vendedor: 'a0000000-0000-4000-8000-000000000002' }).success).toBe(true);
    expect(q.safeParse({}).success).toBe(true);
    expect(q.safeParse({ vendedor: 'maria@exemplo.com' }).success).toBe(false);
    expect(q.safeParse({ vendedor: '11 98765-4321' }).success).toBe(false);
  });
  it('confirmação de link: saída própria da troca de e-mail, neutra e estrita', () => {
    const saida = rota('POST /auth/confirmar').saidas[200]!;
    expect(saida.safeParse({ escopo: 'troca_email', confirmado: true }).success).toBe(true);
    expect(saida.safeParse({ escopo: 'troca_email', confirmado: false }).success).toBe(false);
    expect(saida.safeParse({ escopo: 'troca_email', confirmado: true, email: 'a@b.com' }).success).toBe(false);
    expect(saida.safeParse({ escopo: 'troca_email' }).success).toBe(false);
    const rev = fx.rotas['POST /auth/confirmar']!.valido.saida as Record<string, unknown>;
    expect(saida.safeParse({ ...rev, confirmado: true }).success).toBe(false);
    expect(saida.safeParse({ ...rev, escopo: 'qualquer' }).success).toBe(false);
    expect(JSON.stringify(fx.rotas['POST /auth/confirmar']!.alternativas)).not.toMatch(/vencid/);
  });
});

describe('contratos v2: campo extra recusado em toda entrada e toda saída', () => {
  for (const r of ROTAS_M1) {
    it(r.id, () => {
      const e = fx.rotas[r.id]!.valido;
      for (const parte of ['corpo', 'query', 'params'] as const) {
        const schema = r.entrada[parte];
        if (!schema) continue;
        const base = (e.entrada[parte] as object | undefined) ?? {};
        expect(schema.safeParse({ ...base, campo_extra_proibido: 1 }).success, `${parte} raiz`).toBe(false);
        for (const c of caminhosDeObjeto(base)) {
          expect(schema.safeParse(comExtra(base, c)).success, `${parte} em ${c.join('.') || 'raiz'}`).toBe(false);
        }
      }
      if (e.saida !== null && e.saida !== undefined) {
        const schema = r.saidas[e.status]!;
        for (const c of caminhosDeObjeto(e.saida)) {
          expect(schema.safeParse(comExtra(e.saida, c)).success, `saída em ${c.join('.') || 'raiz'}`).toBe(false);
        }
      }
    });
  }
  it('envelope de erro recusa campo extra, em qualquer nível', () => {
    const ok = montarErro('VERSAO_ALTERADA', 'Versão alterada.', 'a0000000-0000-4000-8000-000000000001');
    expect(EnvelopeErro.safeParse(ok).success).toBe(true);
    expect(EnvelopeErro.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(EnvelopeErro.safeParse({ ...ok, erro: { ...ok.erro, extra: 1 } }).success).toBe(false);
  });
});

describe('contratos v2: erros', () => {
  it('códigos de dominio/estados.ts têm o mesmo HTTP do domínio', () => {
    const ator = (papel: 'dono' | 'moderador' | 'admin' | 'sistema', id?: string) => ({ papel, id });
    const casos: [string, ReturnType<typeof validarTransicao>][] = [
      ['TRANSICAO_INVALIDA', validarTransicao('rascunho', 'ativo', ator('dono', 'd'), { donoId: 'd' })],
      ['PAPEL_NAO_PERMITIDO', validarTransicao('pendente', 'ativo', ator('dono', 'd'), { donoId: 'd' })],
      ['NAO_E_DONO', validarTransicao('rascunho', 'pendente', ator('dono', 'x'), { donoId: 'd' })],
      ['CASO_PROPRIO', validarTransicao('pendente', 'ativo', ator('moderador', 'd'), { donoId: 'd' })],
      ['PAUSA_BLOQUEIA_VENDA', validarTransicao('pausado', 'vendido', ator('dono', 'd'), { donoId: 'd', contaDonoAtiva: true, pausasAbertas: ['denuncia'] })],
      ['LIMITE_ANUNCIOS', validarTransicao('rascunho', 'pendente', ator('dono', 'd'), { donoId: 'd', contaDonoAtiva: true, validacaoCompleta: true, ativosMaisPendentes: 30 })]
    ];
    for (const [cod, r] of casos) {
      expect(r.ok, cod).toBe(false);
      if (!r.ok) {
        expect(r.codigo).toBe(cod);
        expect(CODIGOS_DOMINIO[r.codigo]).toBe(r.http);
        expect(statusDoCodigo(r.codigo)).toBe(r.http);
      }
    }
  });
  it('códigos estáveis exigidos existem com o HTTP esperado', () => {
    expect(CODIGOS_ERRO.VERSAO_ALTERADA).toBe(409);
    expect(CODIGOS_ERRO.PAUSA_BLOQUEIA_VENDA).toBe(409);
    expect(CODIGOS_ERRO.LIMITE_ATINGIDO).toBe(429);
    expect(CODIGOS_ERRO.REAUTENTICACAO_INCOMPLETA).toBe(503);
    expect(CODIGOS_ERRO.CADASTRO_EXPIRADO).toBe(409);
    expect(CODIGOS_ERRO.SEM_CONTATO).toBe(409);
  });
  it('429 exige tentar_em e REAUTENTICACAO_INCOMPLETA usa a mensagem da seção 4', () => {
    const rid = 'a0000000-0000-4000-8000-000000000001';
    expect(EnvelopeErro.safeParse(montarErro('LIMITE_ATINGIDO', 'Muitas tentativas.', rid)).success).toBe(false);
    expect(EnvelopeErro.safeParse(montarErro('LIMITE_ATINGIDO', 'Muitas tentativas.', rid, { tentar_em: '2026-12-01T15:00:00Z' })).success).toBe(true);
    expect(MENSAGEM_REAUTENTICACAO_INCOMPLETA).toMatch(/sessão foi encerrada e nada foi alterado/);
    expect(EnvelopeErro.safeParse(montarErro('REAUTENTICACAO_INCOMPLETA', MENSAGEM_REAUTENTICACAO_INCOMPLETA, rid)).success).toBe(true);
    expect(EnvelopeErro.safeParse({ erro: { codigo: 'INVENTADO', mensagem: 'x' }, requisicao_id: rid }).success).toBe(false);
  });
  it('todo código declarado nas rotas existe, e rotas com ação protegida listam os códigos certos', () => {
    for (const r of [...ROTAS_M1, ...ROTAS_M2_M4]) for (const c of errosDaRota(r)) expect(CODIGOS_ERRO, `${r.id} ${c}`).toHaveProperty(c);
    const acoes = errosDaRota(ROTAS_M1.find((r) => r.id === 'POST /meus-anuncios/:id/acoes')!);
    expect(acoes).toEqual(expect.arrayContaining(['TRANSICAO_INVALIDA', 'VERSAO_ALTERADA', 'PAUSA_BLOQUEIA_VENDA', 'LIMITE_ANUNCIOS']));
    expect(errosDaRota(ROTAS_M1.find((r) => r.id === 'POST /anuncios/:id/contato')!)).toEqual(expect.arrayContaining(['LIMITE_ATINGIDO', 'SEM_CONTATO']));
  });
});

/** Todas as cadeias de caracteres e chaves de um valor. */
function textos(v: unknown, chaves = true): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap((x) => textos(x, chaves));
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => [...(chaves ? [k] : []), ...textos(x, chaves)]);
  return [];
}
const CHAVES_PROIBIDAS = /^(telefone|phone|celular|whatsapp|email|e_mail|contato|contato_id|ip|nome_real|cpf|wa|link_externo)$/i;
function varreduraContato(saidas: unknown[]): string[] {
  const achados: string[] = [];
  for (const s of saidas) {
    for (const t of textos(s, false)) {
      const r = detectarContato(t, { arroba: true });
      if (r.bloqueado) achados.push(`texto "${t}" -> ${r.tipos.join(',')}`);
    }
    const chaves = (v: unknown): string[] =>
      Array.isArray(v) ? v.flatMap(chaves) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...chaves(x)]) : [];
    for (const k of chaves(s)) if (CHAVES_PROIBIDAS.test(k)) achados.push(`chave ${k}`);
  }
  return achados;
}

describe('equivalente do teste 7 do MVP: nenhum contato no conteúdo público', () => {
  const publicas = ROTAS_M1.filter((r) => r.publica);
  const exemplosPublicos = publicas.flatMap((r) => [fx.rotas[r.id]!.valido.saida, ...(fx.rotas[r.id]!.alternativas ?? []).map((a) => a.saida)]);
  it('há rotas públicas de lista, detalhe, perfil e mídia', () => {
    expect(publicas.map((r) => r.id)).toEqual(expect.arrayContaining(['GET /anuncios', 'GET /anuncios/:codigo', 'GET /perfis/:id', 'GET /midia/urls']));
  });
  it('varredura com detectarContato e de chaves: nenhum contato em todos os exemplos públicos', () => {
    expect(varreduraContato(exemplosPublicos)).toEqual([]);
  });
  it('caso negativo plantado: a varredura acusa telefone no título, e-mail no nome e chave telefone', () => {
    const lista = structuredClone(fx.rotas['GET /anuncios']!.valido.saida) as { itens: Record<string, unknown>[] };
    lista.itens[0]!.titulo = 'Moeda rara, chame no 11 98765-4321';
    expect(varreduraContato([lista]).length).toBeGreaterThan(0);
    const perfil = structuredClone(fx.rotas['GET /perfis/:id']!.valido.saida) as Record<string, unknown>;
    perfil.nome = 'maria@exemplo.com.br';
    expect(varreduraContato([perfil]).length).toBeGreaterThan(0);
    expect(varreduraContato([{ ...(perfil as object), telefone: '+5511987654321' }]).length).toBeGreaterThan(0);
    expect(varreduraContato([{ link: 'https://wa.me/5511987654321' }]).length).toBeGreaterThan(0);
  });
  it('os esquemas públicos recusam telefone, e-mail, ip, id de contato e nome real', () => {
    const card = fx.rotas['GET /anuncios']!.valido.saida as { itens: unknown[] };
    for (const campo of ['telefone', 'email', 'ip', 'contato_id', 'nome_real', 'whatsapp']) {
      expect(CartaoAnuncio.safeParse({ ...(card.itens[0] as object), [campo]: 'x' }).success, campo).toBe(false);
      expect(DetalheAnuncioPublico.safeParse({ ...(fx.rotas['GET /anuncios/:codigo']!.valido.saida as object), [campo]: 'x' }).success, campo).toBe(false);
      expect(PerfilPublico.safeParse({ ...(fx.rotas['GET /perfis/:id']!.valido.saida as object), [campo]: 'x' }).success, campo).toBe(false);
    }
  });
  it('texto público de entrada passa por validarTextoPublico (título, descrição, nome, busca)', () => {
    const put = ROTAS_M1.find((r) => r.id === 'PUT /meus-anuncios/:id')!;
    const base = fx.rotas['PUT /meus-anuncios/:id']!.valido.entrada.corpo as Record<string, unknown>;
    for (const campo of ['titulo', 'descricao']) {
      expect(put.entrada.corpo!.safeParse({ ...base, [campo]: 'Ligue para 11 98765-4321 agora mesmo' }).success, campo).toBe(false);
    }
    const busca = ROTAS_M1.find((r) => r.id === 'GET /anuncios')!;
    expect(busca.entrada.query.safeParse({ q: '11 98765-4321' }).success).toBe(false);
    const cad = ROTAS_M1.find((r) => r.id === 'POST /auth/cadastro')!;
    const c = fx.rotas['POST /auth/cadastro']!.valido.entrada.corpo as Record<string, unknown>;
    expect(cad.entrada.corpo!.safeParse({ ...c, nome: 'fulano@exemplo.com' }).success).toBe(false);
  });
});

describe('suspensão (A28), A03, A10, A38 e A44', () => {
  it('suspensão tem motivo e prazo, sem quem decidiu', () => {
    const s = fx.rotas['GET /sessao']!.valido.saida as { suspensao: Record<string, unknown> };
    expect(Object.keys(s.suspensao).sort()).toEqual(['fim', 'motivo']);
    expect(Suspensao.safeParse({ ...s.suspensao, decidido_por: 'x' }).success).toBe(false);
    expect(Suspensao.safeParse({ ...s.suspensao, moderador_id: 'x' }).success).toBe(false);
    expect(Sessao.safeParse(fx.rotas['GET /sessao']!.valido.saida).success).toBe(true);
    expect(Sessao.safeParse({ visitante: true }).success).toBe(true);
    expect(JSON.stringify(fx.rotas['GET /decisoes']!.valido.saida)).not.toMatch(/decidid|moderador/i);
  });
  it('nenhum valor, chave ou contador de A03 no contrato nem nos exemplos', () => {
    const dir = join(RAIZ, 'packages', 'shared', 'src', 'contratos');
    const fontes = readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join(dir, f), 'utf8'));
    const todo = [...fontes, JSON.stringify(fx)].join('\n');
    expect(todo).not.toMatch(/reservar_tentativa|par_conta|conta_ip|janela|max_tentativas|falhas_por|tentativas_restantes|15\s*min|retry[-_]?after\s*[:=]\s*\d/i);
    const e = fx.rotas['POST /auth/login']!;
    expect(Object.keys((e.valido.entrada.corpo as object))).toEqual(['email', 'senha']);
  });
  it('sem curtidas, visualizações, parcelamento, lucro, raridade, selos ou "autêntico" (A10)', () => {
    const todo = JSON.stringify(fx) + readdirSync(join(RAIZ, 'packages', 'shared', 'src', 'contratos')).map((f) => readFileSync(join(RAIZ, 'packages', 'shared', 'src', 'contratos', f), 'utf8')).join('\n');
    expect(todo).not.toMatch(/curtida|visualiza[cç]|parcel|lucro|raridade|selo (ouro|prata|bronze)|verificad[oa]|\baut[êe]ntic[oa]\b|ouro_verificado/i);
  });
  it('nenhuma rota recebe telefone como parâmetro de consulta (A38)', () => {
    for (const r of ROTAS_M1) {
      for (const s of [r.entrada.query, r.entrada.params]) {
        const forma = (s as unknown as { shape?: Record<string, unknown> }).shape ?? {};
        expect(Object.keys(forma).join(','), r.id).not.toMatch(/telefone|phone|celular|whatsapp/i);
      }
    }
  });
  it('valores em R$ 1.234,56 (A44)', () => {
    expect(PrecoFormatado.safeParse(formatarPreco(123456)).success).toBe(true);
    expect(PrecoFormatado.safeParse(formatarPreco(null)).success).toBe(true);
    expect(PrecoFormatado.safeParse('1234.56').success).toBe(false);
  });
});

describe('contratos sem Node (navegador e Worker)', () => {
  it('src/contratos só importa módulos relativos e zod', () => {
    const dir = join(RAIZ, 'packages', 'shared', 'src', 'contratos');
    for (const f of readdirSync(dir)) {
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/node:|require\(|process\.|Buffer\b|__dirname/);
      for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) expect(m[1]!.startsWith('.') || m[1] === 'zod', `${f}: ${m[1]}`).toBe(true);
    }
  });
});
