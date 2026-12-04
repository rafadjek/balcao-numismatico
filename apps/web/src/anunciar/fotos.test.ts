import { describe, expect, it } from 'vitest';
import { FOTO_MAX_BYTES, detectarFormato, dimensoesReduzidas, enviarComRepeticao, excedeMegapixels, formatarTamanho, mensagemErroFoto, mensagemTamanho, MSG_HEIC, REPETIR_ENVIO_MS, validarArquivo } from './fotos';

const bytes = (...n: number[]) => new Uint8Array([...n, ...new Array(16).fill(0)]);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const WEBP = bytes(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP'));
const heif = (marca: string) => bytes(0, 0, 0, 24, ...ascii('ftyp'), ...ascii(marca));

describe('detectarFormato (pelo conteúdo, nunca pelo nome)', () => {
  it('reconhece JPEG, PNG e WebP', () => {
    expect(detectarFormato(JPEG)).toBe('image/jpeg');
    expect(detectarFormato(PNG)).toBe('image/png');
    expect(detectarFormato(WEBP)).toBe('image/webp');
  });
  it('reconhece a família HEIC e o AVIF', () => {
    for (const m of ['heic', 'heix', 'mif1', 'msf1', 'hevc']) expect(detectarFormato(heif(m))).toBe('heif');
    expect(detectarFormato(heif('avif'))).toBe('avif');
  });
  it('texto, HTML e SVG são desconhecidos', () => {
    expect(detectarFormato(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('desconhecido');
    expect(detectarFormato(new TextEncoder().encode('<html><script>'))).toBe('desconhecido');
    expect(detectarFormato(new Uint8Array(0))).toBe('desconhecido');
  });
});

describe('validarArquivo', () => {
  it('aceita foto JPEG mesmo com nome estranho', () => {
    expect(validarArquivo({ nome: 'IMG.heic', tamanho: 1000, cabecalho: JPEG })).toEqual({ ok: true, tipo: 'image/jpeg' });
  });
  it('recusa HEIC com orientação (JPEG ou PNG)', () => {
    const r = validarArquivo({ nome: 'IMG_1.HEIC', tamanho: 2_000_000, cabecalho: heif('heic') });
    expect(r).toEqual({ ok: false, mensagem: MSG_HEIC });
    expect(MSG_HEIC).toMatch(/JPEG/);
  });
  it('recusa .jpg que na verdade é HTML ou SVG', () => {
    for (const t of ['<html>', '<svg ']) {
      const r = validarArquivo({ nome: 'foto.jpg', tamanho: 50, cabecalho: new TextEncoder().encode(t) });
      expect(r.ok).toBe(false);
    }
  });
  it('recusa vazio e gigante', () => {
    expect(validarArquivo({ nome: 'a.jpg', tamanho: 0, cabecalho: JPEG }).ok).toBe(false);
    const g = validarArquivo({ nome: 'a.jpg', tamanho: 80 * 1024 * 1024, cabecalho: JPEG });
    expect(g.ok).toBe(false);
    expect(g.ok ? '' : g.mensagem).toMatch(/80 MB/);
  });
});

describe('redução', () => {
  it('reduz o lado maior a 1600 mantendo a proporção', () => {
    expect(dimensoesReduzidas(4000, 3000)).toEqual({ largura: 1600, altura: 1200, reduzida: true });
    expect(dimensoesReduzidas(3000, 4000)).toEqual({ largura: 1200, altura: 1600, reduzida: true });
  });
  it('nunca amplia', () => {
    expect(dimensoesReduzidas(800, 600)).toEqual({ largura: 800, altura: 600, reduzida: false });
    expect(dimensoesReduzidas(1600, 1600).reduzida).toBe(false);
  });
  it('lado mínimo é 1 px', () => {
    expect(dimensoesReduzidas(100000, 10).altura).toBe(1);
  });
  it('40 megapixels é o teto', () => {
    expect(excedeMegapixels(8000, 5000)).toBe(false);
    expect(excedeMegapixels(8000, 5001)).toBe(true);
  });
});

describe('tamanho e mensagens', () => {
  it('formata em MB com vírgula', () => {
    expect(formatarTamanho(1.5 * 1024 * 1024)).toBe('1,5 MB');
    expect(formatarTamanho(12 * 1024 * 1024)).toBe('12 MB');
    expect(formatarTamanho(300 * 1024)).toBe('300 KB');
  });
  it('acima de 8 MB diz o problema e a saída', () => {
    expect(mensagemTamanho(FOTO_MAX_BYTES)).toBeNull();
    expect(mensagemTamanho(12 * 1024 * 1024)).toBe('O arquivo tem 12 MB. O limite é 8 MB. Tire a foto de novo ou reduza o tamanho.');
  });
  it('erros do servidor têm texto próprio e nunca prometem que a redução bastou', () => {
    for (const c of ['CORPO_GRANDE', 'TIPO_NAO_SUPORTADO', 'IMAGEM_INVALIDA', 'COTA_ARMAZENAMENTO', 'PROCESSADOR_INDISPONIVEL', 'LIMITE_ATINGIDO']) {
      expect(mensagemErroFoto(c, 400).length).toBeGreaterThan(20);
    }
    expect(mensagemErroFoto(undefined, 500)).toMatch(/nosso lado/);
  });
  it('limite: envio simultâneo (espera curta) não fala em "por hoje"; limite de 24 h mostra quando volta', () => {
    const agora = Date.parse('2026-12-04T13:00:00Z');
    const curta = mensagemErroFoto('LIMITE_ATINGIDO', 429, { tentarEm: '2026-12-04T13:00:45Z' }, agora);
    expect(curta).toMatch(/sendo preparadas agora/);
    expect(curta).not.toMatch(/hoje|[Ll]imite/);
    expect(mensagemErroFoto('LIMITE_ATINGIDO', 429, { tentarEm: '2026-12-04T13:02:00Z' }, agora)).toMatch(/sendo preparadas agora/);
    expect(mensagemErroFoto('LIMITE_ATINGIDO', 429, { tentarEm: '2026-12-05T09:30:00Z' }, agora)).toBe('Limite de fotos atingido. Volte a enviar a partir de 05/12 às 06:30.');
    expect(mensagemErroFoto('LIMITE_ATINGIDO', 429, {}, agora)).toBe('Limite de envio de fotos atingido. Tente de novo mais tarde.');
    // Retry-After manda (relógio do servidor): aparelho atrasado ou adiantado não troca o caso
    expect(mensagemErroFoto('LIMITE_ATINGIDO', 429, { tentarEm: '2026-12-04T13:00:45Z', retryAfterS: 45 }, agora + 3_600_000)).toMatch(/sendo preparadas agora/);
    expect(mensagemErroFoto('LIMITE_ATINGIDO', 429, { tentarEm: '2026-12-05T09:30:00Z', retryAfterS: 73_800 }, Date.parse('2026-12-05T09:29:00Z'))).toMatch(/a partir de 05\/12 às 06:30/);
    expect(mensagemErroFoto('LIMITE_ATINGIDO', 429, { retryAfterS: 30 }, agora)).toMatch(/sendo preparadas agora/);
    expect(mensagemErroFoto('LIMITE_ATINGIDO', 429, { tentarEm: 'lixo' }, agora)).toBe('Limite de envio de fotos atingido. Tente de novo mais tarde.');
  });
});

describe('enviarComRepeticao (processador frio, prova L3B2)', () => {
  type R = { ok: true } | { ok: false; erro: { tipo: string; codigo?: string } };
  const indisponivel: R = { ok: false, erro: { tipo: 'api', codigo: 'PROCESSADOR_INDISPONIVEL' } };
  const rodar = async (respostas: R[]) => {
    let n = 0;
    const esperas: number[] = [];
    const r = await enviarComRepeticao(async () => respostas[n++] as R, async (ms) => { esperas.push(ms); });
    return { r, envios: n, esperas };
  };

  it('repete uma vez depois de 2 s quando o processador está indisponível', async () => {
    const { r, envios, esperas } = await rodar([indisponivel, { ok: true }]);
    expect(r.ok).toBe(true);
    expect(envios).toBe(2);
    expect(esperas).toEqual([REPETIR_ENVIO_MS]);
    expect(REPETIR_ENVIO_MS).toBe(2000);
  });

  it('não repete mais de uma vez', async () => {
    const { r, envios } = await rodar([indisponivel, indisponivel, { ok: true }]);
    expect(r).toEqual(indisponivel);
    expect(envios).toBe(2);
  });

  it('vaga presa pelo 1º envio: o LIMITE_ATINGIDO da repetição não troca o aviso de "fora do ar"', async () => {
    const { r, envios } = await rodar([indisponivel, { ok: false, erro: { tipo: 'api', codigo: 'LIMITE_ATINGIDO' } }]);
    expect(r).toEqual(indisponivel);
    expect(envios).toBe(2);
  });

  it('não repete sucesso, outros erros da API, falha de rede nem cancelamento', async () => {
    for (const x of [
      { ok: true },
      { ok: false, erro: { tipo: 'api', codigo: 'IMAGEM_INVALIDA' } },
      { ok: false, erro: { tipo: 'api', codigo: 'LIMITE_ATINGIDO' } },
      { ok: false, erro: { tipo: 'api', codigo: 'INDISPONIVEL' } },
      { ok: false, erro: { tipo: 'rede' } },
      { ok: false, erro: { tipo: 'cancelada' } },
    ] as R[]) {
      const { r, envios, esperas } = await rodar([x, { ok: true }]);
      expect(r).toEqual(x);
      expect(envios).toBe(1);
      expect(esperas).toEqual([]);
    }
  });
});
