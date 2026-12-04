import { describe, expect, it } from 'vitest';
import { lerCorpoExato } from '../src/corpo.ts';
import { assinarEnvelope, CABECALHOS, conferirEnvelope, dentroDoPrazo, PRAZO_GRAVAR_MS } from '../src/envelope.ts';

const CHAVE = '0123456789abcdef'.repeat(4);
const DADOS = { fotoId: '0b6f7e2c-8a1d-4f5e-9c3b-2d1e0f9a8b7c', tamanho: 1234, tipo: 'image/jpeg', destino1600: 'tok.a-1_X', destino480: 'tok.b-2_Y' };
const T = 1_780_000_000_000;

describe('envelope assinado', () => {
  it('ida e volta', async () => {
    const cab = new Headers(await assinarEnvelope(CHAVE, DADOS, T));
    expect(await conferirEnvelope(CHAVE, cab, T + 59_000)).toMatchObject(DADOS);
  });
  it('horário fora de ±60 s, chave errada ou campo trocado: recusa', async () => {
    const orig = await assinarEnvelope(CHAVE, DADOS, T);
    expect(await conferirEnvelope(CHAVE, new Headers(orig), T + 60_001)).toBeNull();
    expect(await conferirEnvelope(CHAVE, new Headers(orig), T - 60_001)).toBeNull();
    expect(await conferirEnvelope('fedcba9876543210'.repeat(4), new Headers(orig), T)).toBeNull();
    for (const [k, v] of [[CABECALHOS.id, '1b6f7e2c-8a1d-4f5e-9c3b-2d1e0f9a8b7c'], [CABECALHOS.tamanho, '1235'], [CABECALHOS.tipo, 'image/png'],
      [CABECALHOS.d1600, 'outro'], [CABECALHOS.d480, 'outro'], [CABECALHOS.nonce, '0'.repeat(32)], [CABECALHOS.ts, String(T + 1)], [CABECALHOS.v, '2']] as const) {
      expect(await conferirEnvelope(CHAVE, new Headers({ ...orig, [k]: v }), T), k).toBeNull();
    }
    const sem = { ...orig } as Record<string, string>;
    delete sem[CABECALHOS.assinatura];
    expect(await conferirEnvelope(CHAVE, new Headers(sem), T)).toBeNull();
  });
  it('chave curta ou fora do formato: assinar lança e conferir recusa', async () => {
    await expect(assinarEnvelope('ab'.repeat(31), DADOS, T)).rejects.toThrow();
    await expect(assinarEnvelope('zz'.repeat(32), DADOS, T)).rejects.toThrow();
    await expect(assinarEnvelope('0'.repeat(64), DADOS, T)).rejects.toThrow(); // trivial
    const cab = new Headers(await assinarEnvelope(CHAVE, DADOS, T));
    expect(await conferirEnvelope('', cab, T)).toBeNull();
  });
  it('dados fora do formato não são assinados', async () => {
    await expect(assinarEnvelope(CHAVE, { ...DADOS, tamanho: 8 * 1024 * 1024 + 1 }, T)).rejects.toThrow();
    await expect(assinarEnvelope(CHAVE, { ...DADOS, fotoId: 'x' }, T)).rejects.toThrow();
    await expect(assinarEnvelope(CHAVE, { ...DADOS, destino1600: 'a\nb' }, T)).rejects.toThrow();
  });
  it('o valor único muda a cada envelope', async () => {
    const a = await assinarEnvelope(CHAVE, DADOS, T); const b = await assinarEnvelope(CHAVE, DADOS, T);
    expect(a[CABECALHOS.nonce]).not.toBe(b[CABECALHOS.nonce]);
  });
});

describe('prazo para gravar', () => {
  it('40 s depois do horário assinado ainda grava; 1 ms depois, não (abaixo dos 60 s do BFF, com 15 s de envio)', () => {
    expect(dentroDoPrazo(T, T + PRAZO_GRAVAR_MS)).toBe(true);
    expect(dentroDoPrazo(T, T + PRAZO_GRAVAR_MS + 1)).toBe(false);
    expect(PRAZO_GRAVAR_MS + 15_000).toBeLessThan(60_000);
  });
});

const fluxo = (...partes: number[]) => new ReadableStream<Uint8Array>({
  start(c) { for (const n of partes) c.enqueue(new Uint8Array(n).fill(7)); c.close(); }
});

describe('lerCorpoExato', () => {
  it('tamanho exato em vários pedaços', async () => {
    const r = await lerCorpoExato(fluxo(3, 4, 3), 10);
    expect(r instanceof Uint8Array && r.length).toBe(10);
  });
  it('mais bytes que o declarado: grande; menos: curto; sem corpo: curto', async () => {
    expect(await lerCorpoExato(fluxo(6, 6), 10)).toBe('grande');
    expect(await lerCorpoExato(fluxo(4, 4), 10)).toBe('curto');
    expect(await lerCorpoExato(null, 10)).toBe('curto');
  });
});
