import { WhatsAppInbound } from '@balcao/shared';

export interface DebounceBuffer {
  key: string;
  chatId: string;
  senderPhone: string;
  isGroup: boolean;
  messages: WhatsAppInbound[];
  timer: NodeJS.Timeout | null;
}

export type DebounceFlushHandler = (buffer: DebounceBuffer) => Promise<void> | void;

export class WhatsAppDebounceService {
  private buffers = new Map<string, DebounceBuffer>();

  constructor(private readonly windowMs = 120_000) {}

  enqueue(msg: WhatsAppInbound, onFlush: DebounceFlushHandler): { buffered: boolean; count: number; key: string } {
    const key = `${msg.chatId}:${msg.senderPhone}`;
    const existing = this.buffers.get(key);

    if (existing) {
      if (existing.timer) clearTimeout(existing.timer);
      existing.messages.push(msg);
      existing.timer = setTimeout(() => void this.flush(key, onFlush), this.windowMs);
      return { buffered: true, count: existing.messages.length, key };
    }

    const buffer: DebounceBuffer = {
      key,
      chatId: msg.chatId,
      senderPhone: msg.senderPhone,
      isGroup: msg.isGroup,
      messages: [msg],
      timer: setTimeout(() => void this.flush(key, onFlush), this.windowMs)
    };
    this.buffers.set(key, buffer);
    return { buffered: true, count: 1, key };
  }

  async flush(key: string, onFlush: DebounceFlushHandler): Promise<void> {
    const buffer = this.buffers.get(key);
    if (!buffer) return;
    if (buffer.timer) clearTimeout(buffer.timer);
    this.buffers.delete(key);
    await onFlush(buffer);
  }

  getPendingCount(chatId: string, senderPhone: string): number {
    return this.buffers.get(`${chatId}:${senderPhone}`)?.messages.length ?? 0;
  }

  clearAll(): void {
    for (const b of this.buffers.values()) {
      if (b.timer) clearTimeout(b.timer);
    }
    this.buffers.clear();
  }
}
