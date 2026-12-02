import { EntradaWhatsApp } from './tipos';

export interface DebounceBuffer {
  key: string;
  chatId: string;
  senderPhone: string;
  isGroup: boolean;
  messages: EntradaWhatsApp[];
  timer: unknown;
}

export type DebounceFlushHandler = (buffer: DebounceBuffer) => Promise<void> | void;

/** Relógio injetável: nos testes entra um falso; em produção, o do Node. */
export interface Relogio {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const relogioReal: Relogio = {
  setTimeout(fn, ms) {
    const h = setTimeout(fn, ms);
    h.unref?.();
    return h;
  },
  clearTimeout(h) {
    clearTimeout(h as NodeJS.Timeout);
  }
};

export class WhatsAppDebounceService {
  private buffers = new Map<string, DebounceBuffer>();

  constructor(
    private readonly windowMs = 120_000,
    private readonly relogio: Relogio = relogioReal
  ) {}

  enqueue(msg: EntradaWhatsApp, onFlush: DebounceFlushHandler): { buffered: boolean; count: number; key: string } {
    const key = `${msg.chatId}:${msg.senderPhone}`;
    const existing = this.buffers.get(key);

    if (existing) {
      if (existing.timer) this.relogio.clearTimeout(existing.timer);
      existing.messages.push(msg);
      existing.timer = this.relogio.setTimeout(() => void this.flush(key, onFlush), this.windowMs);
      return { buffered: true, count: existing.messages.length, key };
    }

    const buffer: DebounceBuffer = {
      key,
      chatId: msg.chatId,
      senderPhone: msg.senderPhone,
      isGroup: msg.isGroup,
      messages: [msg],
      timer: this.relogio.setTimeout(() => void this.flush(key, onFlush), this.windowMs)
    };
    this.buffers.set(key, buffer);
    return { buffered: true, count: 1, key };
  }

  async flush(key: string, onFlush: DebounceFlushHandler): Promise<void> {
    const buffer = this.buffers.get(key);
    if (!buffer) return;
    if (buffer.timer) this.relogio.clearTimeout(buffer.timer);
    this.buffers.delete(key);
    await onFlush(buffer);
  }

  getPendingCount(chatId: string, senderPhone: string): number {
    return this.buffers.get(`${chatId}:${senderPhone}`)?.messages.length ?? 0;
  }

  clearAll(): void {
    for (const b of this.buffers.values()) {
      if (b.timer) this.relogio.clearTimeout(b.timer);
    }
    this.buffers.clear();
  }
}
