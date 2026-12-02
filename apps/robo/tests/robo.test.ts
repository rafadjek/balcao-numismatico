import { describe, it, expect, vi, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  WhatsAppDebounceService,
  Relogio,
  parseEvolutionWebhook,
  mascararNumero,
  processarMensagem,
  ContextoRobo,
  EntradaWhatsApp,
  ResultadoFsm,
  OPCOES_MENU,
  RODAPE_SAIR
} from '../src';

const ctxBase: ContextoRobo = {
  estado: 'INICIAL',
  vinculado: true,
  grupoAutorizado: false,
  captacaoRespondida: false,
  linkSite: 'https://exemplo.invalid'
};
const ctx = (p: Partial<ContextoRobo> = {}): ContextoRobo => ({ ...ctxBase, ...p });

const priv = (text: string, extra: Partial<EntradaWhatsApp> = {}): EntradaWhatsApp => ({
  messageId: 'm' + Math.random(),
  chatId: '551100000001@s.whatsapp.net',
  senderPhone: '+551100000001',
  isGroup: false,
  fromMe: false,
  text,
  ...extra
});
const grupo = (text: string, extra: Partial<EntradaWhatsApp> = {}): EntradaWhatsApp =>
  priv(text, { chatId: '120363000000001@g.us', isGroup: true, ...extra });

const todos: ResultadoFsm[] = [];
const run = (m: EntradaWhatsApp, c: ContextoRobo) => {
  const r = processarMensagem(m, c);
  todos.push(r);
  return r;
};

// Relógio falso controlado à mão.
function relogioFalso() {
  let id = 0;
  const ativos = new Map<number, () => void>();
  const r: Relogio = {
    setTimeout: (fn) => {
      ativos.set(++id, fn);
      return id;
    },
    clearTimeout: (h) => void ativos.delete(h as number)
  };
  return { r, ativos, dispara: () => [...ativos.values()].forEach((f) => f()) };
}

describe('Equivalente do teste 4: debounce', () => {
  const m = (id: string, extra: Partial<EntradaWhatsApp>): EntradaWhatsApp => ({
    messageId: id, chatId: 'chat1', senderPhone: '+551100000002', isGroup: false, fromMe: false, ...extra
  });

  it('agrupa mensagens e dispara uma única vez no flush', async () => {
    const d = new WhatsAppDebounceService(5000, relogioFalso().r);
    const onFlush = vi.fn();
    d.enqueue(m('1', { imageUrl: 'https://x.invalid/1.jpg' }), () => {});
    d.enqueue(m('2', { text: 'R$ 500' }), () => {});
    expect(d.getPendingCount('chat1', '+551100000002')).toBe(2);
    await d.flush('chat1:+551100000002', onFlush);
    await d.flush('chat1:+551100000002', onFlush);
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(onFlush.mock.calls[0][0].messages).toHaveLength(2);
    expect(d.getPendingCount('chat1', '+551100000002')).toBe(0);
  });

  it('cada mensagem reinicia a janela e o relógio dispara uma vez, sem timer sobrando', () => {
    const rf = relogioFalso();
    const d = new WhatsAppDebounceService(5000, rf.r);
    const onFlush = vi.fn();
    d.enqueue(m('1', { text: 'a' }), onFlush);
    d.enqueue(m('2', { text: 'b' }), onFlush);
    expect(rf.ativos.size).toBe(1);
    rf.dispara();
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(rf.ativos.size).toBe(0);
  });

  it('clearAll cancela timers pendentes', () => {
    const rf = relogioFalso();
    const d = new WhatsAppDebounceService(5000, rf.r);
    d.enqueue(m('1', { text: 'a' }), vi.fn());
    d.clearAll();
    expect(rf.ativos.size).toBe(0);
  });

  describe('com timers falsos do Vitest', () => {
    afterEach(() => vi.useRealTimers());
    it('dispara só após a janela', () => {
      vi.useFakeTimers();
      const d = new WhatsAppDebounceService(1000);
      const onFlush = vi.fn();
      d.enqueue(m('1', { text: 'a' }), onFlush);
      vi.advanceTimersByTime(999);
      expect(onFlush).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(onFlush).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('Equivalente do teste 8: parser da Evolution', () => {
  it('traduz privado e grupo', () => {
    const p = parseEvolutionWebhook({
      event: 'messages.upsert',
      data: { key: { id: 'ev-1', remoteJid: '551100000011@s.whatsapp.net', fromMe: false }, pushName: 'Teste', message: { conversation: 'Oi' } }
    });
    expect(p).toMatchObject({ isGroup: false, senderPhone: '+551100000011', text: 'Oi', fromMe: false });

    const g = parseEvolutionWebhook({
      event: 'messages.upsert',
      data: {
        key: { id: 'ev-2', remoteJid: '120363000000001@g.us', participant: '552100000022@s.whatsapp.net', fromMe: false },
        message: { imageMessage: { caption: '960 Réis 1868 R$ 1200', url: 'https://cdn.invalid/img.jpg' } }
      }
    });
    expect(g).toMatchObject({
      isGroup: true, chatId: '120363000000001@g.us', senderPhone: '+552100000022', imageUrl: 'https://cdn.invalid/img.jpg'
    });
  });

  it('ignora status, outros eventos e conteúdo inútil', () => {
    const key = { id: 'x', remoteJid: 'status@broadcast' };
    expect(parseEvolutionWebhook({ event: 'messages.upsert', data: { key, message: { conversation: 'a' } } })).toBeNull();
    expect(parseEvolutionWebhook({ event: 'connection.update', data: {} })).toBeNull();
    expect(parseEvolutionWebhook({ data: { key: { id: 'y', remoteJid: '551100000011@s.whatsapp.net' }, message: {} } })).toBeNull();
  });

  it('não confia no formato', () => {
    for (const lixo of [null, undefined, 42, 'x', [], {}, { data: 5 }, { data: { key: { id: 1, remoteJid: 2 } } },
      { event: 7 }, { data: { key: { id: 'a', remoteJid: 'abc@s.whatsapp.net' }, message: { conversation: 'a' } } },
      { data: { key: { id: 'a', remoteJid: '120363000000001@g.us' }, message: { conversation: 'a' } } }]) {
      expect(parseEvolutionWebhook(lixo)).toBeNull();
    }
  });

  it('limita o tamanho do texto e mascara números em log', () => {
    const r = parseEvolutionWebhook({
      data: { key: { id: 'a', remoteJid: '551100000011@s.whatsapp.net' }, message: { conversation: 'x'.repeat(10000) } }
    });
    expect(r?.text?.length).toBe(4000);
    const m = mascararNumero('+551100000011');
    expect(m).not.toContain('551100000011');
    expect(m).toMatch(/^\+55\*+11$/);
  });
});

describe('Equivalente do teste 5: anti-loop', () => {
  it('ignora mensagem própria, e a mesma mensagem de terceiro é atendida', () => {
    const propria = run(priv('Oi', { fromMe: true }), ctx());
    expect(propria).toMatchObject({ ignorado: true, respostas: [], acoes: [] });
    const terceiro = run(priv('Oi'), ctx());
    expect(terceiro.ignorado).toBe(false);
    expect(terceiro.respostas.length).toBe(1);
  });

  it('ignora mensagens com #NUM- no privado e no grupo, mas atende o mesmo texto sem o código', () => {
    const c = ctx({ grupoAutorizado: true });
    for (const m of [priv('Oferta #NUM-1001'), grupo('#balcao Oferta #NUM-1001')]) {
      const r = run(m, c);
      expect(r).toMatchObject({ ignorado: true, respostas: [], acoes: [] });
    }
    expect(run(priv('Oferta 1001'), c).acoes).toEqual([{ tipo: 'buscar', termo: 'Oferta 1001' }]);
    expect(run(grupo('#balcao Oferta 1001'), c).acoes[0].tipo).toBe('captacao_pendente');
  });

  it('só o comando "vendido #NUM-x" do privado passa pelo anti-loop', () => {
    expect(run(priv('Vendido #NUM-1042'), ctx()).acoes).toEqual([{ tipo: 'marcar_vendido', codigo: '#NUM-1042' }]);
    expect(run(priv('vendido #NUM-1042 hoje'), ctx()).ignorado).toBe(true);
    expect(run(grupo('vendido #NUM-1042'), ctx({ grupoAutorizado: true })).ignorado).toBe(true);
  });
});

describe('Equivalente do teste 6: menu', () => {
  it('"Oi" devolve menu de 5 botões com lista numerada equivalente', () => {
    const r = run(priv('Oi'), ctx());
    expect(r.respostas).toHaveLength(1);
    expect(r.respostas[0].botoes).toHaveLength(5);
    OPCOES_MENU.forEach((o, i) => expect(r.respostas[0].texto).toContain(`${i + 1}. ${o.title}`));
    expect(r.contexto.estado).toBe('MENU_INICIAL');
  });

  it('aceita 1 a 5 no menu e o mesmo número fora do menu vira busca', () => {
    const c = ctx({ estado: 'MENU_INICIAL' });
    expect(run(priv('1'), c).contexto.estado).toBe('AGUARDANDO_BUSCA');
    expect(run(priv('2'), c).contexto.estado).toBe('AGUARDANDO_FOTOS');
    expect(run(priv('3'), c).acoes).toEqual([{ tipo: 'listar_meus_anuncios' }]);
    expect(run(priv('4'), c).contexto.estado).toBe('AGUARDANDO_ALERTA_TERMO');
    expect(run(priv('5'), c).acoes).toEqual([{ tipo: 'desativar_alertas' }]);
    expect(run(priv('2'), ctx({ estado: 'AGUARDANDO_BUSCA' })).acoes).toEqual([{ tipo: 'buscar', termo: '2' }]);
  });

  it('botão e número dão o mesmo resultado', () => {
    const c = ctx({ estado: 'MENU_INICIAL' });
    const a = processarMensagem(priv('3'), c);
    const b = processarMensagem(priv('', { buttonReplyId: 'MENU_MEUS', text: undefined }), c);
    expect(b.acoes).toEqual(a.acoes);
  });
});

describe('SAIR/PARAR (A70)', () => {
  it.each(['SAIR', 'sair', 'Sair!', 'PARAR', 'parar', ' parar. '])('"%s" desativa alertas', (t) => {
    for (const estado of ['INICIAL', 'MENU_INICIAL', 'AGUARDANDO_SIM_ALERTA', 'AGUARDANDO_FOTOS'] as const) {
      const r = run(priv(t), ctx({ estado, vinculado: false, termoPendente: 'x' }));
      expect(r.acoes).toEqual([{ tipo: 'desativar_alertas' }]);
      expect(r.respostas).toHaveLength(1);
      expect(r.contexto.termoPendente).toBeUndefined();
    }
  });
  it('não confunde frase longa com SAIR', () => {
    expect(run(priv('quero sair para comprar'), ctx()).acoes.some((a) => a.tipo === 'desativar_alertas')).toBe(false);
  });
});

describe('Fluxos privados', () => {
  it('sem vínculo: anunciar, vendido, meus anúncios e fotos pedem vínculo e nada mais', () => {
    const c = ctx({ vinculado: false, estado: 'MENU_INICIAL' });
    for (const m of [priv('2'), priv('vendido #NUM-1042'), priv('meus anúncios'), priv('', { imageUrl: 'https://x.invalid/a.jpg', text: undefined }), priv('4')]) {
      expect(run(m, c).acoes).toEqual([{ tipo: 'pedir_vinculo' }]);
    }
    expect(run(priv('vincular abc123'), c).acoes).toEqual([{ tipo: 'vincular_conta', codigo: 'ABC123' }]);
  });

  it('foto de conta vinculada vira ação de agrupar mídia, nunca publicação', () => {
    const r = run(priv('', { imageUrl: 'https://x.invalid/a.jpg', text: undefined }), ctx());
    expect(r.acoes).toEqual([{ tipo: 'agrupar_midia', chatId: '551100000001@s.whatsapp.net' }]);
    expect(JSON.stringify(r)).not.toMatch(/ativo|publicad/i);
  });

  it('alerta só é criado após SIM explícito', () => {
    const a = run(priv('960 Réis'), ctx({ estado: 'AGUARDANDO_ALERTA_TERMO' }));
    expect(a.acoes).toEqual([]);
    expect(a.respostas[0].texto).toContain(RODAPE_SAIR);
    expect(a.respostas[0].texto).toMatch(/SIM/);
    const sim = run(priv('sim'), a.contexto);
    expect(sim.acoes).toEqual([{ tipo: 'criar_alerta', termo: '960 Réis', versaoTexto: 'alerta-v1' }]);
    const nao = run(priv('talvez'), a.contexto);
    expect(nao.acoes).toEqual([]);
    expect(nao.contexto.estado).toBe('MENU_INICIAL');
  });

  it('a FSM é pura: não altera o contexto recebido e repete o resultado', () => {
    const c = ctx({ estado: 'MENU_INICIAL' });
    const copia = JSON.stringify(c);
    const m = priv('1');
    expect(processarMensagem(m, c)).toEqual(processarMensagem(m, c));
    expect(JSON.stringify(c)).toBe(copia);
  });
});

describe('Grupos (A76 a A78)', () => {
  it('grupo não autorizado é ignorado, mesmo com gatilho', () => {
    expect(run(grupo('#balcao 960 Réis'), ctx())).toMatchObject({ ignorado: true, respostas: [], acoes: [] });
  });
  it('grupo autorizado sem gatilho é descartado', () => {
    expect(run(grupo('bom dia pessoal'), ctx({ grupoAutorizado: true }))).toMatchObject({ ignorado: true, acoes: [] });
  });
  it('com gatilho gera só captação pendente e uma única resposta no grupo', () => {
    const c = ctx({ grupoAutorizado: true });
    const a = run(grupo('@balcao vendo 960 Réis'), c);
    expect(a.acoes.map((x) => x.tipo)).toEqual(['captacao_pendente']);
    expect(a.respostas).toHaveLength(1);
    expect(a.respostas[0].para).toBe('120363000000001@g.us');
    const b = run(grupo('#balcao outra'), a.contexto);
    expect(b.respostas).toHaveLength(0);
    expect(b.acoes.map((x) => x.tipo)).toEqual(['captacao_pendente']);
  });
  it('nenhuma combinação em grupo produz ação de publicação ou busca/anúncio', () => {
    const proibidas = new Set(['agrupar_midia', 'buscar', 'marcar_vendido', 'criar_alerta', 'listar_meus_anuncios']);
    for (const t of ['#balcao', '1', 'menu', 'vendido #NUM-1042', 'sair', '#balcao menu']) {
      for (const aut of [true, false]) {
        const r = processarMensagem(grupo(t, { imageUrl: 'https://x.invalid/a.jpg' }), ctx({ grupoAutorizado: aut, estado: 'MENU_INICIAL' }));
        expect(r.acoes.every((a) => !proibidas.has(a.tipo))).toBe(true);
      }
    }
  });
});

describe('Textos (branding, A74)', () => {
  it('nenhuma resposta tem emoji, telefone nem termos removidos', () => {
    const entradas = ['oi', 'menu', '1', '2', '3', '4', 'sair', 'vincular', '960 Réis'];
    for (const estado of ['INICIAL', 'MENU_INICIAL', 'AGUARDANDO_ALERTA_TERMO'] as const) {
      for (const vinculado of [true, false]) {
        for (const t of entradas) run(priv(t), ctx({ estado, vinculado }));
      }
    }
    run(grupo('#balcao x'), ctx({ grupoAutorizado: true }));
    const textos = todos.flatMap((r) => r.respostas.map((x) => x.texto + ' ' + (x.botoes ?? []).map((b) => b.title).join(' ')));
    expect(textos.length).toBeGreaterThan(20);
    for (const t of textos) {
      expect(t).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(t).not.toMatch(/\+?\d[\d\s().-]{7,}\d/);
      expect(t).not.toMatch(/revenda|facebook|margem|wa\.me|catálogo|pdf/i);
    }
  });
});

describe('Isolamento do pacote (L1b)', () => {
  const dir = join(__dirname, '..', 'src');
  const arquivos = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  it('importa só arquivos relativos do próprio pacote ou node:', () => {
    expect(arquivos.length).toBeGreaterThanOrEqual(5);
    for (const f of arquivos) {
      const src = readFileSync(join(dir, f), 'utf8');
      const imports = [...src.matchAll(/(?:from|require\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const i of imports) expect(i, `${f} importa ${i}`).toMatch(/^\.\/|^node:/);
    }
  });
  it('não usa rede, banco, ambiente nem módulos do MVP', () => {
    for (const f of arquivos) {
      const src = readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(src, f).not.toMatch(/\bfetch\s*\(|process\.env|XMLHttpRequest|node:(http|https|net|dns)|apps\/api|memory-store|@balcao\//);
    }
  });
  it('package.json não depende de outros workspaces nem de bibliotecas de rede/banco', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).sort()).toEqual(['@types/node', 'typescript', 'vitest']);
  });
});
