/**
 * Limpeza do destino com relógio simulado (plano 12, item 6, e A45): 29/30/31 dias, envio interrompido (48 h), manifesto
 * ausente, vazio ou corrompido, diário de 37 dias, e o cenário "restaurar o dump do dia 1 no dia 20" com X e Y.
 * Roda o executor de verdade (executarCompleto/executarLimpeza) contra uma pasta local, com fonte e dump falsos (sem banco).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chaveTemporaria, decifrar, sha256 } from '../cifra.ts';
import { DestinoPasta } from '../destino.ts';
import { executarCompleto, executarDiario, executarLimpeza, lerConjuntos, type DepsCompleto } from '../executar.ts';
import type { Fonte } from '../fonte.ts';
import { planejarLimpeza } from '../limpeza.ts';
import { conferirConjunto, json, lerNome, nomeDatado, type Manifesto } from '../manifesto.ts';
import { desempacotar } from '../pacote.ts';

const DIA = 86_400_000;
let pasta: string;
let relogio: Date;
let chave: { identidade: string; destinatario: string };

beforeEach(async () => {
  pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-limpeza-'));
  relogio = new Date('2026-12-01T06:00:00Z');
  chave = await chaveTemporaria();
});
afterEach(() => fs.rmSync(pasta, { recursive: true, force: true }));

const nomeDe = (id: string) => crypto.createHash('sha256').update(`nome:${id}`).digest('hex');
const fotoBytes = (id: string) => new TextEncoder().encode(`foto ${id}`);
const uuid = () => crypto.randomUUID();

/** Fonte falsa: banco de mentira com a lista de fotos ativas; conta concluídos e downloads. */
function fonteFalsa(estado: { ativas: string[]; concluidos: string[]; baixadas: string[]; diario?: unknown[]; validadeS?: number; pedidos?: number[] }): Fonte {
  return {
    async iniciar(modo) { return { execucao_id: uuid(), modo, plano: [] }; },
    async diario() { return { linhas: (estado.diario ?? []) as never, proximo_cursor: null }; },
    async objetos(_e, ids) {
      estado.pedidos?.push(ids.length);
      const exp = new Date(relogio.getTime() + (estado.validadeS ?? 60) * 1000).toISOString();
      return { objetos: ids.filter((i) => estado.ativas.includes(i)).map((id) => ({ id, nome: nomeDe(id), url: `https://bff.exemplo.test/midia/${id}/1600?e=${exp}`, expira_em: exp })) };
    },
    async concluir(e) { estado.concluidos.push(e); return { confirmado: true }; },
    async baixar(url) {
      const id = /midia\/([^/]+)\//.exec(url)?.[1] as string;
      const e = new URL(url).searchParams.get('e');
      if (e && Date.parse(e) <= relogio.getTime()) throw new Error('link vencido'); // o BFF responde 403
      estado.baixadas.push(id);
      relogio = new Date(relogio.getTime() + 5_000); // cifrar + enviar cada foto leva tempo
      return fotoBytes(id);
    },
  };
}

function deps(estado: Parameters<typeof fonteFalsa>[0], destino: DestinoPasta, extra: Partial<DepsCompleto> = {}): DepsCompleto {
  return {
    fonte: fonteFalsa(estado), destino, publica: chave.destinatario, agora: () => relogio, log: () => undefined,
    dump: async () => ({ dump: new TextEncoder().encode('DUMP'), retrato: { conta: { n: 1, h: 'x' } }, fotosAtivas: [...estado.ativas], versaoServidor: 17 }),
    verificarRestauracao: async () => undefined,
    fotosAtivas: async () => [...estado.ativas],
    ...extra,
  };
}

const fotosNoDestino = (d: DestinoPasta) => d.listar().then((l) => l.filter((a) => lerNome(a.nome)?.tipo === 'foto').map((a) => a.nome).sort());

describe('ciclo completo com pasta local', () => {
  it('envia dump, fotos, mapa, manifesto e final; tudo decifra com a chave privada e confere', async () => {
    const dest = new DestinoPasta(pasta, () => relogio);
    const est = { ativas: [uuid(), uuid()], concluidos: [] as string[], baixadas: [] as string[] };
    const r = await executarCompleto(deps(est, dest));
    expect(r).toMatchObject({ ok: true, dump: true, fotos: 2 });
    expect(est.concluidos).toHaveLength(1);
    const conj = await lerConjuntos(dest);
    expect(conj).toHaveLength(1);
    const c = conj[0];
    if (c?.estado !== 'valido') throw new Error('conjunto inválido');
    expect(c.manifesto.total_banco).toBe(2);
    const dump = await dest.ler(c.manifesto.dump?.nome as string);
    expect(desempacotar(await decifrar(dump as Uint8Array, chave.identidade)).dump).toEqual(new TextEncoder().encode('DUMP'));
    for (const f of c.manifesto.fotos) expect(sha256((await dest.ler(f.nome)) as Uint8Array)).toBe(f.sha256);
    // o manifesto em claro não tem id de foto nem dado pessoal: só nomes HMAC, hash e tamanho
    const texto = new TextDecoder().decode((await dest.ler(nomeDatado('manifesto', c.dia, c.exec))) as Uint8Array);
    for (const id of est.ativas) expect(texto).not.toContain(id);
  });

  it('muitas fotos novas: link de 60 s perto de vencer é pedido de novo, só para aquela foto (FOTO_INACESSIVEL de 07/12/2026)', async () => {
    const dest = new DestinoPasta(pasta, () => relogio);
    const est = { ativas: Array.from({ length: 30 }, uuid), concluidos: [] as string[], baixadas: [] as string[], pedidos: [] as number[] };
    const r = await executarCompleto(deps(est, dest));
    expect(r).toMatchObject({ ok: true, fotos: 30 });
    expect(est.baixadas).toHaveLength(30);
    expect(est.pedidos[0]).toBe(30);
    expect(est.pedidos.slice(1).every((n) => n === 1)).toBe(true);
    expect(est.pedidos.length).toBeGreaterThan(1);
  });

  it('foto já copiada não é baixada de novo (imutável, mesmo nome); foto nova é', async () => {
    const dest = new DestinoPasta(pasta, () => relogio);
    const a = uuid();
    const est = { ativas: [a], concluidos: [] as string[], baixadas: [] as string[] };
    await executarCompleto(deps(est, dest));
    relogio = new Date(relogio.getTime() + DIA);
    const b = uuid();
    est.ativas.push(b);
    await executarCompleto(deps(est, dest));
    expect(est.baixadas).toEqual([a, b]);
  });

  it('dump falhando: manifesto de fotos sai mesmo assim, mas a execução não é concluída (painel mostra falha)', async () => {
    const dest = new DestinoPasta(pasta, () => relogio);
    const est = { ativas: [uuid()], concluidos: [] as string[], baixadas: [] as string[] };
    const r = await executarCompleto(deps(est, dest, { verificarRestauracao: async () => { throw new Error('contagem'); } }));
    expect(r.ok).toBe(false);
    expect(est.concluidos).toHaveLength(0);
    const c = (await lerConjuntos(dest))[0];
    expect(c?.estado).toBe('valido');
    if (c?.estado === 'valido') expect(c.manifesto.dump).toBeNull();
    expect((await dest.listar()).some((x) => x.nome.startsWith('dump-'))).toBe(false);
    // destino que lista o final mas falha ao lê-lo: conjunto corrompido (trava a limpeza de fotos), nunca "incompleto"
    const falho = Object.assign(Object.create(dest) as DestinoPasta, { ler: async () => null });
    expect((await lerConjuntos(falho))[0]?.estado).toBe('corrompido');
    const r2 = await executarLimpeza(deps(est, falho));
    expect(r2.alertas).toContain('MANIFESTO_CORROMPIDO');
  });

  it('diário: cifrado, enviado, conferido e só então concluído', async () => {
    const dest = new DestinoPasta(pasta, () => relogio);
    const linhas = [{ tabela: 'supressao', id: uuid(), hmac: null, metadados: { tipo: 'exclusao', efeito: 'executada', em: relogio.toISOString(), referencia: uuid() } }];
    const est = { ativas: [], concluidos: [] as string[], baixadas: [] as string[], diario: linhas };
    expect((await executarDiario(deps(est, dest))).ok).toBe(true);
    const arq = (await dest.listar()).find((a) => a.nome.startsWith('diario-'));
    const claro = JSON.parse(new TextDecoder().decode(await decifrar((await dest.ler(arq?.nome as string)) as Uint8Array, chave.identidade))) as { linhas: unknown[] };
    expect(claro.linhas).toEqual(linhas);
    expect(est.concluidos).toHaveLength(1);
  });
});

describe('restauração antiga + limpeza (plano 12, relógio simulado)', () => {
  it('dump do dia 1, X e Y no dia 10, restaura o dia 1 no dia 20 e reenvia Y: X some em até 30 dias do último manifesto; Y fica, sem duplicata', async () => {
    const inicio = new Date('2026-12-01T06:00:00Z').getTime();
    const dest = new DestinoPasta(pasta, () => relogio);
    const A = uuid(); const X = uuid(); const Y = uuid();
    const est = { ativas: [A], concluidos: [] as string[], baixadas: [] as string[] };
    const rodarDia = async (dia: number) => {
      relogio = new Date(inicio + (dia - 1) * DIA);
      await executarCompleto(deps(est, dest));
      return executarLimpeza(deps(est, dest));
    };
    for (let d = 1; d <= 9; d++) await rodarDia(d);
    est.ativas.push(X, Y);
    for (let d = 10; d <= 19; d++) await rodarDia(d);
    // dia 20: o banco volta ao dump do dia 1 (só A); o diário é reaplicado e Y é reenviada com o MESMO id
    est.ativas = [A, Y];
    let ultimoComX = 19;
    for (let d = 20; d <= 60; d++) {
      const r = await rodarDia(d);
      expect(r.alertas).toEqual([]);
      const fotos = await fotosNoDestino(dest);
      expect(fotos.filter((n) => n === `foto-${nomeDe(Y)}.age`)).toHaveLength(1); // nunca duplica
      expect(fotos).toContain(`foto-${nomeDe(A)}.age`);
      if (fotos.includes(`foto-${nomeDe(X)}.age`)) ultimoComX = d;
    }
    // último manifesto que lista X é o do dia 19; X tem de sumir em até 30 dias depois dele
    expect(ultimoComX).toBeGreaterThanOrEqual(19 + 28);
    expect(ultimoComX).toBeLessThanOrEqual(19 + 30);
    // dumps e manifestos: nada com 29 dias ou mais, exceto o último manifesto válido
    const nomes = (await dest.listar()).map((a) => a.nome);
    for (const n of nomes) {
      const x = lerNome(n);
      if (x && x.tipo !== 'foto' && x.tipo !== 'diario') expect(Date.parse(`${x.dia}T00:00:00Z`)).toBeGreaterThan(relogio.getTime() - 29 * DIA);
    }
  });
});

describe('regra pura da limpeza', () => {
  const agora = new Date('2026-12-31T12:00:00Z');
  const ref = (nome: string) => ({ nome, sha256: 'a'.repeat(64), tamanho: 10 });
  const foto = (n: string) => `foto-${n.repeat(64).slice(0, 64)}.age`;
  function conjunto(dia: string, exec: string, fotos: string[], gerado = `${dia}T06:00:00Z`) {
    const m: Manifesto = { versao: 1, tipo: 'retencao', dia, execucao: exec, gerado_em: gerado, total_banco: fotos.length, fotos: fotos.map((f) => ref(foto(f))), dump: null, mapa: ref(nomeDatado('mapa', dia, exec)) };
    const bm = json(m);
    const bf = json({ versao: 1, tipo: 'final', dia, execucao: exec, gerado_em: gerado, manifesto: { nome: nomeDatado('manifesto', dia, exec), sha256: sha256(bm) } });
    return { bm, bf, nomes: [nomeDatado('manifesto', dia, exec), nomeDatado('final', dia, exec), nomeDatado('mapa', dia, exec)] };
  }
  const arquivo = (nome: string, modificado: Date) => ({ nome, tamanho: 10, modificado });

  it('29, 30 e 31 dias: com 28 fica; a partir de 29 sai (fica só o último manifesto válido)', () => {
    const dias = { '2026-12-03': 'aaaaaaa1', '2026-12-02': 'aaaaaaa2', '2026-12-01': 'aaaaaaa3' } as const; // 28, 29 e 30 dias
    const arquivos = Object.entries(dias).flatMap(([d, e]) => [nomeDatado('dump', d, e), nomeDatado('manifesto', d, e), nomeDatado('final', d, e)].map((n) => arquivo(n, new Date(`${d}T07:00:00Z`))));
    const conjuntos = Object.entries(dias).map(([d, e]) => { const c = conjunto(d, e, ['1']); return conferirConjunto(d, e, c.bm, c.bf, c.nomes); });
    expect(conjuntos.every((c) => c.estado === 'valido')).toBe(true);
    const p = planejarLimpeza(arquivos, conjuntos, agora);
    expect(p.apagar).toContain(nomeDatado('dump', '2026-12-02', 'aaaaaaa2'));
    expect(p.apagar).toContain(nomeDatado('dump', '2026-12-01', 'aaaaaaa3'));
    expect(p.apagar).not.toContain(nomeDatado('dump', '2026-12-03', 'aaaaaaa1'));
    expect(p.apagar).toContain(nomeDatado('manifesto', '2026-12-01', 'aaaaaaa3'));
    expect(p.apagar).not.toContain(nomeDatado('manifesto', '2026-12-03', 'aaaaaaa1'));
  });

  it('manifesto ausente, vazio ou corrompido: nenhuma foto sai (e há alerta); envio interrompido sai só com manifesto válido e após 48 h', () => {
    const velha = arquivo(foto('1'), new Date(agora.getTime() - 3 * DIA));
    const nova = arquivo(foto('2'), new Date(agora.getTime() - 47 * 3_600_000));
    // ausente
    let p = planejarLimpeza([velha, nova], [], agora);
    expect(p.apagar).toEqual([]);
    expect(p.alertas).toContain('FOTOS_SEM_MANIFESTO_RECENTE');
    // vazio (lista vazia nunca vale como "nenhuma foto ativa")
    const vazio = conjunto('2026-12-31', 'bbbbbbb1', [], '2026-12-31T06:00:00Z');
    p = planejarLimpeza([velha, nova], [conferirConjunto('2026-12-31', 'bbbbbbb1', vazio.bm, vazio.bf, vazio.nomes)], agora);
    expect(p.apagar).toEqual([]);
    // corrompido (final não confere com o manifesto)
    const bom = conjunto('2026-12-31', 'bbbbbbb2', ['3'], '2026-12-31T06:00:00Z');
    const ruim = conjunto('2026-12-30', 'bbbbbbb3', ['3']);
    const corrompido = conferirConjunto('2026-12-30', 'bbbbbbb3', json({ lixo: 1 }), ruim.bf, ruim.nomes);
    p = planejarLimpeza([velha, nova], [conferirConjunto('2026-12-31', 'bbbbbbb2', bom.bm, bom.bf, bom.nomes), corrompido], agora);
    expect(p.apagar).toEqual([]);
    expect(p.alertas).toContain('MANIFESTO_CORROMPIDO');
    // tudo certo: a velha não listada sai; a nova (47 h, envio em andamento) fica
    p = planejarLimpeza([velha, nova], [conferirConjunto('2026-12-31', 'bbbbbbb2', bom.bm, bom.bf, bom.nomes)], agora);
    expect(p.alertas).toEqual([]);
    expect(p.apagar).toEqual([velha.nome]);
  });

  it('diário: sai com 37 dias, mas o mais recente fica sempre; nome desconhecido nunca é apagado', () => {
    const arqs = [
      arquivo(nomeDatado('diario', '2026-11-20', 'ccccccc1'), agora), // 41 dias
      arquivo(nomeDatado('diario', '2026-11-25', 'ccccccc2'), agora), // 36 dias
      arquivo('outro-arquivo.txt', new Date(0)),
    ];
    expect(planejarLimpeza(arqs, [], agora).apagar).toEqual([nomeDatado('diario', '2026-11-20', 'ccccccc1')]);
    expect(planejarLimpeza([arquivo(nomeDatado('diario', '2026-10-01', 'ccccccc3'), agora)], [], agora).apagar).toEqual([]);
    // dois do mesmo dia (velho): fica o que chegou por último, não o de sufixo "maior"
    const cedo = arquivo(nomeDatado('diario', '2026-10-01', 'fffffff1'), new Date(agora.getTime() - 3_600_000));
    const tarde = arquivo(nomeDatado('diario', '2026-10-01', '00000001'), agora);
    expect(planejarLimpeza([cedo, tarde], [], agora).apagar).toEqual([cedo.nome]);
  });
});
