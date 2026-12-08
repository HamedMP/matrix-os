import type { StreamCursor, StreamFrame } from "@matrix-os/contracts/public-api";
import type { ConnectionMonitor } from "./connection.js";
import type { StreamConnector } from "./subscribe.js";
import { joinUrl, type ClientAuth } from "./transport-http.js";

/** Streams reconnect at least this often; resuming from the cursor makes that seamless. */
export const MAX_STREAM_MS = 30 * 60_000;
/** No byte for this long (three missed heartbeats) means the stream is gone. */
export const STREAM_SILENCE_MS = 45_000;
const MAX_EVENT_CHARS = 1024 * 1024;

/**
 * Connects to `GET <base>/api/v1/stream/<operation>?after=` (spec 2773 S5)
 * and turns server-sent events into stream frames. Heartbeats only keep the
 * connection marked alive.
 */
export function sseConnector<E>(options: {
  baseUrl: string;
  operation: string;
  input?: Readonly<Record<string, string | undefined>>;
  auth: ClientAuth;
  fetch?: typeof fetch;
  connection?: ConnectionMonitor;
}): StreamConnector<E> {
  const fetcher: typeof fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  return (after: StreamCursor | undefined, handlers) => {
    const controller = new AbortController();
    let ended = false;
    let silence: ReturnType<typeof setTimeout> | null = null;
    const end = () => {
      if (ended) return;
      ended = true;
      if (silence) clearTimeout(silence);
      handlers.onClose();
    };
    const touch = () => {
      if (silence) clearTimeout(silence);
      silence = setTimeout(() => controller.abort(), STREAM_SILENCE_MS);
    };
    void (async () => {
      try {
        const headers: Record<string, string> = { accept: "text/event-stream" };
        if (options.auth.kind === "bearer") headers.authorization = `Bearer ${typeof options.auth.token === "string" ? options.auth.token : await options.auth.token()}`;
        const params = new URLSearchParams();
        if (after !== undefined) params.set("after", after);
        for (const [key, value] of Object.entries(options.input ?? {})) {
          if (value !== undefined) params.set(key, value);
        }
        const query = params.toString();
        const url = joinUrl(options.baseUrl, `/api/v1/stream/${encodeURIComponent(options.operation)}`);
        const response = await fetcher(query ? `${url}${url.includes("?") ? "&" : "?"}${query}` : url, {
          headers, credentials: options.auth.kind === "session" ? "include" : "omit",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(MAX_STREAM_MS)]),
        });
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          ended = true;
          if (silence) clearTimeout(silence);
          handlers.onFatal?.(response.status === 401 ? "unauthorized" : response.status === 403 ? "denied" : "not_found");
          return;
        }
        if (!response.ok || !response.body) return end();
        handlers.onOpen();
        touch();
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          touch();
          buffer += value;
          if (buffer.length > MAX_EVENT_CHARS) break;
          let boundary: number;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
            if (!data || data === "{}") { options.connection?.markAlive(); continue; }
            try { handlers.onFrame(JSON.parse(data) as StreamFrame<E>); }
            catch (error: unknown) {
              if (!(error instanceof SyntaxError)) throw error;
              console.warn("[matrix-client] stream frame unreadable");
            }
          }
        }
      } catch (error: unknown) {
        if (!(error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))) {
          console.warn("[matrix-client] stream failed", error instanceof Error ? error.name : "UnknownError");
        }
      }
      end();
    })();
    return { close: () => { ended = true; if (silence) clearTimeout(silence); controller.abort(); } };
  };
}
