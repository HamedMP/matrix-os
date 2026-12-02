import { MAX_APP_RESPONSE_CHUNKS } from "@matrix-os/contracts";

/** Rejects when the signal aborts, even if the work itself ignores it. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("App request unavailable"));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Reads a JSON reply while counting its bytes, and stops at the limit. */
export async function readBoundedJsonReply(response: Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > maxBytes) { await response.body?.cancel(); throw new Error("App response unavailable"); }
  if (!response.body?.getReader) throw new Error("App response unavailable");
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch((error: unknown) => console.warn("[mobile-app-bridge] cancellation failed", error instanceof Error ? error.name : "UnknownError")); };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  let chunks = 0;
  try {
    for (;;) {
      const chunk = await untilAborted(reader.read(), signal);
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes || ++chunks > MAX_APP_RESPONSE_CHUNKS) { await reader.cancel(); throw new Error("App response unavailable"); }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
  return JSON.parse(text) as unknown;
}
