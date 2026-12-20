import { FIGMA_REST_PRESET } from "@matrix-os/contracts/figma-integration";

export class FigmaConnectionError extends Error {
  constructor(readonly code: "invalid" | "conflict" | "unavailable" | "provider" | "expired" | "rejected") {
    super("Figma connection unavailable");
    this.name = "FigmaConnectionError";
  }
}

async function beforeDeadline<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void = () => undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new FigmaConnectionError("provider"));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function requestFigma(input: {
  url: URL;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  fetcher?: typeof fetch;
  maxBytes: number;
}): Promise<unknown> {
  if (input.url.origin !== new URL(FIGMA_REST_PRESET.url).origin || !input.url.pathname.startsWith("/v1/")
    || input.url.username || input.url.password || input.url.hash) throw new FigmaConnectionError("invalid");
  const signal = AbortSignal.timeout(10_000);
  const response = await beforeDeadline(() => (input.fetcher ?? fetch)(input.url, {
    method: input.method, headers: { Accept: "application/json", ...input.headers }, body: input.body, redirect: "error", signal,
  }), signal);
  const length = response.headers.get("content-length");
  if (!response.ok || !response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > input.maxBytes))) {
    void response.body?.cancel().catch((error: unknown) => console.warn("[figma] response cancellation failed", error instanceof Error ? error.name : "unknown"));
    if (response.status === 401) throw new FigmaConnectionError("expired");
    if (response.status === 400 && input.url.pathname === "/v1/oauth/refresh") throw new FigmaConnectionError("rejected");
    throw new FigmaConnectionError("provider");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await beforeDeadline(() => reader.read(), signal);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > input.maxBytes || chunks.length >= 4096) throw new FigmaConnectionError("provider");
      chunks.push(next.value);
    }
    signal.throwIfAborted();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))) as unknown;
  } catch (error: unknown) {
    void reader.cancel().catch((cancelError: unknown) => console.warn("[figma] response cancellation failed", cancelError instanceof Error ? cancelError.name : "unknown"));
    if (error instanceof FigmaConnectionError) throw error;
    throw new FigmaConnectionError("provider");
  } finally {
    reader.releaseLock();
  }
}
