export async function withinProviderDeadline<T>(operation: () => Promise<T>, signal: AbortSignal,
  deadlineError: () => unknown = () => signal.reason): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void = () => undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(deadlineError());
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export function discardProviderBody(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null): void {
  void body?.cancel().catch((error: unknown) => console.warn("[integrations] response cancellation failed", error instanceof Error ? error.name : "unknown"));
}

export async function readProviderJson(response: Response, signal: AbortSignal, maxBytes: number): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (!response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))) {
    discardProviderBody(response.body);
    throw new Error("Integration response unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await withinProviderDeadline(() => reader.read(), signal);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes || chunks.length >= 4096) throw new Error("Integration response unavailable");
      chunks.push(next.value);
    }
    signal.throwIfAborted();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))) as unknown;
  } catch (error: unknown) {
    discardProviderBody(reader);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
