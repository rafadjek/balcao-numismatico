import { describe, expect, it } from 'vitest';
import { contarPorAlvo, fimDaSuspensao, idadeDe, ordenarDenuncias, textoErroDecisao } from './regras';

const AGORA = Date.parse('2026-12-02T12:00:00Z');
const antes = (min: number) => new Date(AGORA - min * 60_000).toISOString();

describe('idadeDe', () => {
  it('formata dias, horas e minutos e marca atraso após 24 h', () => {
    expect(idadeDe(antes(3 * 1440 + 4 * 60), AGORA)).toMatchObject({ texto: '3 d 4 h', atrasado: true });
    expect(idadeDe(antes(320), AGORA)).toMatchObject({ texto: '5 h 20 min', atrasado: false });
    expect(idadeDe(antes(12), AGORA).texto).toBe('12 min');
    expect(idadeDe(antes(0), AGORA).texto).toBe('agora');
  });
});

describe('ordenarDenuncias', () => {
  it('põe alvos com 3 ou mais denúncias primeiro e o mais antigo antes', () => {
    const itens = [
      { alvo_id: 'a', criada_em: antes(10) },
      { alvo_id: 'b', criada_em: antes(100) },
      { alvo_id: 'b', criada_em: antes(50) },
      { alvo_id: 'b', criada_em: antes(20) },
      { alvo_id: 'c', criada_em: antes(500) },
    ];
    expect(contarPorAlvo(itens).get('b')).toBe(3);
    expect(ordenarDenuncias(itens).map((i) => i.alvo_id)).toEqual(['b', 'b', 'b', 'c', 'a']);
  });
});

describe('fimDaSuspensao', () => {
  it('vale até 23:59:59 de Brasília e recusa passado ou data inexistente', () => {
    expect(fimDaSuspensao('2026-12-10', AGORA)).toBe('2026-12-11T02:59:59Z');
    expect(fimDaSuspensao('2026-12-01', AGORA)).toBeNull();
    expect(fimDaSuspensao('2026-02-31', AGORA)).toBeNull();
    expect(fimDaSuspensao('', AGORA)).toBeNull();
  });
});

describe('textoErroDecisao', () => {
  it('conhece os códigos da moderação e ignora os outros', () => {
    expect(textoErroDecisao('JA_DECIDIDO')?.fila).toBe(true);
    expect(textoErroDecisao('VERSAO_ALTERADA')?.recarregar).toBe(true);
    expect(textoErroDecisao('ESPERA_24H')).not.toBeNull();
    expect(textoErroDecisao('QUALQUER')).toBeNull();
  });
});
