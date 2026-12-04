/**
 * Lê o corpo do envio com o tamanho EXATO declarado no envelope (plano 8, item 1). Nunca guarda mais que `tamanho` bytes:
 * um corpo maior é cortado e recusado ('grande'); um menor também ('curto'). Sem corpo = 'curto'.
 */
export async function lerCorpoExato(
  corpo: ReadableStream<Uint8Array> | null, tamanho: number
): Promise<Uint8Array<ArrayBuffer> | 'grande' | 'curto'> {
  if (!corpo) return 'curto';
  const saida = new Uint8Array(tamanho);
  let n = 0;
  const leitor = corpo.getReader();
  try {
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      if (n + value.length > tamanho) { await leitor.cancel().catch(() => undefined); return 'grande'; }
      saida.set(value, n);
      n += value.length;
    }
  } finally {
    leitor.releaseLock();
  }
  return n === tamanho ? saida : 'curto';
}
