import { describe, expect, it } from 'vitest';
import { appDeTeste, CHAVE_TICK, envValido, envelope, pedido, semCors } from './suporte.ts';
import { criarNoncesEmMemoria } from '../src/interno.ts';
import { assinarChamada } from '../../agendador/src/assinatura.ts';

const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const env = envValido();
const CORPO = JSON.stringify({ lote: 5 });

function montar(agora = () => T0) {
  const app = appDeTeste({ agora, nonces: criarNoncesEmMemoria(agora) });
  const enviar = (cab: Record<string, string>, corpo: string = CORPO) => app.request(...pedido('/api/interno/tick', { origem: null, corpo, cab }), env);
  const assinar = (opc: Partial<Parameters<typeof assinarChamada>[0]> = {}, corpo = CORPO) =>
    assinarChamada({ chave: CHAVE_TICK, metodo: 'POST', caminho: '/api/interno/tick', corpo, agora: T0, ...opc });
  return { app, enviar, assinar };
}

describe('/api/interno/tick (HMAC, janela de ±60 s, valor único)', () => {
  it('assinatura do agendador é aceita e não tem efeito de negócio', async () => {
    const { enviar, assinar } = montar();
    const r = await enviar(await assinar());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ contagens: { processados: 0 } });
    semCors(r);
  });
  it('janela: ±60 s aceitos; 61 s antes e depois recusados (401)', async () => {
    const { enviar, assinar } = montar();
    for (const d of [-60_000, 60_000, 0]) expect((await enviar(await assinar({ agora: T0 + d }))).status, String(d)).toBe(200);
    for (const d of [-61_000, 61_000, -3_600_000]) expect((await enviar(await assinar({ agora: T0 + d }))).status, String(d)).toBe(401);
  });
  it('repetição do mesmo valor único: 401 na segunda vez, mesmo com assinatura boa', async () => {
    const { enviar, assinar } = montar();
    const cab = await assinar();
    expect((await enviar(cab)).status).toBe(200);
    const r = await enviar(cab);
    expect(r.status).toBe(401);
    expect((await envelope(r)).erro.codigo).toBe('ASSINATURA_INVALIDA');
  });
  it('repetição depois de a janela passar continua recusada', async () => {
    let t = T0;
    const { enviar, assinar } = montar(() => t);
    const cab = await assinar({ nonce: 'N'.repeat(22) });
    expect((await enviar(cab)).status).toBe(200);
    t = T0 + 11 * 60_000;
    expect((await enviar(cab)).status).toBe(401);
  });
  it('chave errada, corpo adulterado, caminho ou método diferentes: 401', async () => {
    const { enviar, assinar } = montar();
    expect((await enviar(await assinar({ chave: 'x'.repeat(40) }))).status).toBe(401);
    expect((await enviar(await assinar(), JSON.stringify({ lote: 4 }))).status).toBe(401);
    expect((await enviar(await assinar({ caminho: '/api/interno/outro' }))).status).toBe(401);
    expect((await enviar(await assinar({ metodo: 'PUT' }))).status).toBe(401);
  });
  it('cabeçalhos ausentes, versão errada, assinatura malformada ou horário fora de formato: 401', async () => {
    const { enviar, assinar } = montar();
    const base = await assinar();
    expect((await enviar({})).status).toBe(401);
    for (const k of Object.keys(base)) {
      const c = { ...base };
      delete c[k];
      expect((await enviar(c)).status, k).toBe(401);
    }
    expect((await enviar({ ...base, 'x-balcao-versao': '2' })).status).toBe(401);
    expect((await enviar({ ...base, 'x-balcao-assinatura': 'abc' })).status).toBe(401);
    expect((await enviar({ ...base, 'x-balcao-horario': '2026-12-01' })).status).toBe(401);
    expect((await enviar({ ...base, 'x-balcao-nonce': 'curto' })).status).toBe(401);
  });
  it('assinatura boa, mas corpo fora do contrato: 400', async () => {
    const { enviar, assinar } = montar();
    for (const corpo of ['{"lote":6}', '{"lote":0}', '{"lote":1,"x":1}', '{}']) {
      expect((await enviar(await assinar({}, corpo), corpo)).status, corpo).toBe(400);
    }
  });
  it('sem armazém de valores únicos (produção em L1g): 503 só depois de verificar a assinatura', async () => {
    const app = appDeTeste({ agora: () => T0 });
    const cab = await assinarChamada({ chave: CHAVE_TICK, metodo: 'POST', caminho: '/api/interno/tick', corpo: CORPO, agora: T0 });
    expect((await app.request(...pedido('/api/interno/tick', { origem: null, corpo: CORPO, cab }), env)).status).toBe(503);
    const ruim = await app.request(...pedido('/api/interno/tick', { origem: null, corpo: CORPO, cab: { ...cab, 'x-balcao-assinatura': 'A'.repeat(43) } }), env);
    expect(ruim.status).toBe(401);
  });
  it('GET no tick não existe (404)', async () => {
    const { app } = montar();
    expect((await app.request(...pedido('/api/interno/tick', { metodo: 'GET' }), env)).status).toBe(404);
  });
});
