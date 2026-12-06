import { describe, expect, it } from 'vitest';
import { appDeTeste, envValido, pedido } from './suporte.ts';
import { criarLimiteIp, foraDoLimite } from '../src/limite-ip.ts';

describe('limite por IP (janela de 1 minuto)', () => {
  it('leitura e escrita têm cotas separadas; outro IP segue livre; a janela nova zera', () => {
    let t = 1_000_000;
    const conferir = criarLimiteIp({ leituras: 3, escritas: 1 }, () => t);
    expect([1, 2, 3].map(() => conferir('1.1.1.1', false).ok)).toEqual([true, true, true]);
    expect(conferir('1.1.1.1', false)).toEqual({ ok: false, retryAfterS: 60 });
    expect(conferir('1.1.1.1', true).ok).toBe(true);
    expect(conferir('1.1.1.1', true).ok).toBe(false);
    expect(conferir('2.2.2.2', false).ok).toBe(true);
    t += 45_000;
    expect(conferir('1.1.1.1', false)).toEqual({ ok: false, retryAfterS: 15 });
    t += 15_000;
    expect(conferir('1.1.1.1', false).ok).toBe(true);
  });
  it('não cresce sem fim: passou do teto de IPs, recomeça', () => {
    const conferir = criarLimiteIp({ leituras: 1, escritas: 1, maxIps: 2 }, () => 0);
    conferir('a', false);
    expect(conferir('a', false).ok).toBe(false);
    conferir('b', false); // 2 IPs guardados: o próximo pedido recomeça a contagem
    expect(conferir('a', false).ok).toBe(true);
  });
  it('rotas internas assinadas e a saúde ficam fora', () => {
    expect(foraDoLimite('/api/interno/tick')).toBe(true);
    expect(foraDoLimite('/api/interno/robo/mensagem')).toBe(true);
    expect(foraDoLimite('/api/saude')).toBe(true);
    expect(foraDoLimite('/api/anuncios')).toBe(false);
  });
});

describe('no servidor: 429 LIMITE_ATINGIDO com Retry-After', () => {
  it('passou da cota, responde 429 sem chegar na rota; a saúde continua respondendo', async () => {
    const app = appDeTeste({ limiteIp: { leituras: 2, escritas: 1 } });
    const env = envValido();
    const ler = () => app.request(...pedido('/api/teste/leitura', { metodo: 'GET' }), env);
    expect((await ler()).status).toBe(200);
    expect((await ler()).status).toBe(200);
    const r = await ler();
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(((await r.json()) as { erro: { codigo: string } }).erro.codigo).toBe('LIMITE_ATINGIDO');
    expect((await app.request(...pedido('/api/saude', { metodo: 'GET' }), env)).status).toBe(200);
  });
  it('sem a opção (testes locais e integração), nada é limitado', async () => {
    const app = appDeTeste();
    const env = envValido();
    for (let i = 0; i < 5; i++) expect((await app.request(...pedido('/api/teste/leitura', { metodo: 'GET' }), env)).status).toBe(200);
  });
});
