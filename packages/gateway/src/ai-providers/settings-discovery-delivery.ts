import { streamSSE } from "hono/streaming";
import type { Context } from "hono";
import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { settingsDiscoveryPreview } from "./settings-discovery-preview.js";

type Snapshot = ProviderSettingsSnapshot;
type Outcome = { value: Snapshot } | { error: unknown };

async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// A gateway serves one computer. Share only running observations of the same owner and
// read mode. Apply the request's negotiated fields independently on every response.
export function createSettingsDiscoveryDelivery() {
  const running = new Map<string, { result: Promise<Outcome>; reads: number }>();
  return async (context: Context, key: string, read: (signal: AbortSignal) => Promise<Snapshot>,
    preview: () => Promise<Snapshot>, project: (value: Snapshot) => Snapshot) => {
    let entry = running.get(key);
    if (!entry) {
      if (running.size >= 8) return busy(context);
      const signal = AbortSignal.timeout(150_000);
      const result = read(signal).then(value => ({ value }), (error: unknown) => ({ error }))
        .finally(() => running.delete(key));
      entry = { result, reads: 0 };
      running.set(key, entry);
    }
    // Promise subscribers remain attached until completion, including disconnected readers.
    if (++entry.reads > 64) return busy(context);
    const accept = context.req.header("accept");
    const streaming = accept === "text/event-stream";
    const first = accept?.includes("application/json") ? await entry.result : await within(entry.result, streaming ? 20 : 450);
    if (first && "error" in first) throw first.error;
    if (first && !streaming) return context.json(project(first.value));

    const initial = first ? undefined : await within(preview(), 150) ?? settingsDiscoveryPreview(null, new Date());
    if (!streaming && initial) {
      context.header("x-matrix-settings-discovery", "pending");
      return context.json(project(initial));
    }
    const result = entry.result;
    context.header("X-Accel-Buffering", "no");
    const response = streamSSE(context, async stream => {
      if (initial) await stream.writeSSE({ event: "preview", data: JSON.stringify(project(initial)) });
      const done = first ?? await within(result, 150_000);
      if (stream.aborted) return;
      if (done && "value" in done) {
        await stream.writeSSE({ event: "snapshot", data: JSON.stringify(project(done.value)) });
      } else {
        await stream.writeSSE({ event: "error", data: '{"code":"provider_settings_unavailable"}' });
      }
    });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  };
}

function busy(context: Context) {
  return context.json({ error: { code: "provider_settings_unavailable", message: "Provider settings are busy." } }, 503);
}
