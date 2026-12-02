import { describe, expect, it } from 'vitest';
import { detectarContato, mascararContato, validarTextoPublico, MARCA_MASCARA } from '../src/texto';
import { NEGATIVOS, POSITIVOS, POSITIVOS_ARROBA } from './corpus-contato';

describe('filtro de contato: positivos', () => {
  it('o corpus tem pelo menos 40 positivos e 40 negativos', () => {
    expect(POSITIVOS.length).toBeGreaterThanOrEqual(40);
    expect(NEGATIVOS.length).toBeGreaterThanOrEqual(40);
  });
  it.each(POSITIVOS.map((p) => [...p]))('barra: %s (%s)', (texto, tipo) => {
    const r = detectarContato(texto);
    expect(r.bloqueado, texto).toBe(true);
    expect(r.tipos, texto).toContain(tipo);
    for (const a of r.achados) expect(texto.slice(a.inicio, a.fim)).toBe(a.trecho);
  });
  it('@usuário só com a opção ligada', () => {
    for (const t of POSITIVOS_ARROBA) {
      expect(detectarContato(t).bloqueado).toBe(false);
      expect(detectarContato(t, { arroba: true }).tipos).toContain('arroba');
    }
    expect(detectarContato('joao@gmail.com', { arroba: true }).tipos).toEqual(['email']);
  });
});

describe('filtro de contato: negativos (sem falso positivo no domínio)', () => {
  it.each(NEGATIVOS.map((t) => [t]))('deixa passar: %s', (texto) => {
    const r = detectarContato(texto);
    expect(r.achados.map((a) => a.trecho), texto).toEqual([]);
    expect(r.bloqueado).toBe(false);
  });
});

describe('posições e mascaramento', () => {
  it('devolve as posições no texto original, mesmo com invisíveis e acentos', () => {
    const texto = 'Moeda ótima. Ligue 11\u{200B} 99999-1234 agora';
    const r = detectarContato(texto);
    expect(r.achados).toHaveLength(1);
    const a = r.achados[0];
    expect(texto.slice(a.inicio, a.fim)).toContain('99999-1234');
    expect(texto.slice(0, a.inicio)).toBe('Moeda ótima. Ligue ');
    expect(mascararContato(texto)).toBe(`Moeda ótima. Ligue ${MARCA_MASCARA} agora`);
  });
  it('junta trechos sobrepostos (wa.me com telefone vira um achado)', () => {
    const r = detectarContato('wa.me/5511999991234');
    expect(r.achados).toHaveLength(1);
    expect(r.achados[0].tipo).toBe('whatsapp');
  });
  it('mascara vários contatos e preserva o resto', () => {
    const t = 'a joao@gmail.com b (21) 3333-4444 c';
    expect(mascararContato(t, undefined, '***')).toBe('a *** b *** c');
  });
  it('validarTextoPublico dá mensagem para a tela', () => {
    expect(validarTextoPublico('960 Réis 1868')).toEqual({ ok: true });
    const r = validarTextoPublico('zap 99999-1234');
    expect(r.ok).toBe(false);
  });
  it('entrada vazia ou não texto não quebra', () => {
    expect(detectarContato('').bloqueado).toBe(false);
    expect(detectarContato(undefined as unknown as string).bloqueado).toBe(false);
  });
});

describe('A14/R9: texto público, o equivalente do teste 3 (wa.me)', () => {
  it('telefone e wa.me são detectados e bloqueados em título e descrição', () => {
    for (const t of ['Moeda rara, chama 11 99999-1234', 'compre em https://wa.me/5511999991234', 'wa.me/11999991234']) {
      const r = validarTextoPublico(t);
      expect(r.ok, t).toBe(false);
    }
  });
});

describe('desempenho e ReDoS', () => {
  const casos: Record<string, string> = {
    'texto comum': 'Moeda de prata 960 Réis 1868, peso 9,00 g, 28 mm. '.repeat(100).slice(0, 5000),
    'só dígitos': '1'.repeat(5000),
    'dígitos e espaços': '1 '.repeat(2500),
    'espaços': ' '.repeat(5000) + 'a',
    'pontos': '.'.repeat(5000),
    'a@': 'a'.repeat(2500) + '@' + 'a.'.repeat(1250),
    'arrobas': '@'.repeat(5000),
    'domínio longo': 'a'.repeat(5000) + '.com',
    'hifens': 'a-'.repeat(2500),
    'ponto repetido': 'ponto '.repeat(800),
    'palavras-dígito': 'um dois '.repeat(625),
    'colchetes': '[ '.repeat(2500),
    'invisíveis': ('1' + '\u{200B}').repeat(2500)
  };
  it.each(Object.entries(casos))('5 mil caracteres em menos de 50 ms: %s', (_nome, texto) => {
    detectarContato(texto.slice(0, 200)); // aquecimento
    const t0 = performance.now();
    detectarContato(texto, { arroba: true });
    expect(performance.now() - t0).toBeLessThan(50);
  });
  it('crescimento linear: 40 mil caracteres continua rápido', () => {
    const t0 = performance.now();
    detectarContato('1 '.repeat(20000), { arroba: true });
    detectarContato('a'.repeat(40000) + '.com');
    expect(performance.now() - t0).toBeLessThan(400);
  });
});
