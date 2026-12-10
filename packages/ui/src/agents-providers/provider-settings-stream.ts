import { ProviderSettingsSnapshotSchema, type ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { parseSseFrames } from "../brain/brain-client.js";

const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const invalid = () => new Error("Invalid provider settings response");

export async function readProviderSettingsStream(response: Response, signal: AbortSignal,
  onPreview: (snapshot: ProviderSettingsSnapshot) => void): Promise<ProviderSettingsSnapshot> {
  if (!response.ok || !response.body) throw invalid();
  const events = response.headers.get("content-type")?.split(";", 1)[0]?.trim() === "text/event-stream";
  const reader = response.body.getReader();
  const abort = () => {
    void reader.cancel().catch((error: unknown) => {
      console.warn("[provider-settings] Discovery stream cancellation failed", error instanceof Error ? error.name : "UnknownError");
    });
  };
  signal.addEventListener("abort", abort, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  let bytes = 0;
  let receivedPreview = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) {
        if (events) throw invalid();
        return ProviderSettingsSnapshotSchema.parse(JSON.parse(buffer + decoder.decode()));
      }
      bytes += chunk.value.byteLength;
      if (bytes > MAX_SNAPSHOT_BYTES * (events ? 2 : 1)) throw invalid();
      buffer += decoder.decode(chunk.value, { stream: true });
      if (!events) continue;
      const parsed = parseSseFrames(buffer);
      buffer = parsed.rest;
      for (const { event, data } of parsed.frames) {
        if (event !== "preview" && event !== "snapshot" || data.length > MAX_SNAPSHOT_BYTES) throw invalid();
        const snapshot = ProviderSettingsSnapshotSchema.parse(JSON.parse(data));
        if (event === "snapshot") return snapshot;
        if (receivedPreview || snapshot.access.mode !== "read_only" || snapshot.supportedActions.length) throw invalid();
        receivedPreview = true;
        onPreview(snapshot);
      }
    }
  } finally {
    signal.removeEventListener("abort", abort);
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}
