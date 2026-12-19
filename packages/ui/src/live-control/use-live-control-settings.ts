import { useEffect, useState } from "react";
import { LiveControlSettingsSchema, type LiveControlSettings } from "@matrix-os/contracts/live-control";
import { LiveControlSettingsConflict, type LiveControlSettingsClient } from "./settings-client.js";

export type LiveControlSettingsStatus = "loading" | "ready" | "saving" | "saved" | "error" | "conflict";
const report = (context: string, error: unknown) => console.warn(`[live-control] ${context}`, error instanceof Error ? error.name : "UnknownError");

/**
 * Loads and saves the owner's Live Control settings through the host's client.
 * A failed or conflicting save leaves the draft as the owner left it.
 */
export function useLiveControlSettings(client: LiveControlSettingsClient) {
  const [saved, setSaved] = useState<LiveControlSettings | null>(null);
  const [draft, setDraft] = useState<LiveControlSettings | null>(null);
  const [status, setStatus] = useState<LiveControlSettingsStatus>("loading");

  function accept(body: unknown, next: LiveControlSettingsStatus) {
    const parsed = LiveControlSettingsSchema.parse(body);
    setSaved(parsed);
    setDraft(parsed);
    setStatus(next);
  }
  function load(signal: AbortSignal) {
    setStatus("loading");
    client.load(signal).then((body) => { if (!signal.aborted) accept(body, "ready"); }).catch((error: unknown) => {
      if (signal.aborted) return;
      report("settings unavailable", error);
      setStatus("error");
    });
  }
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
    // Loaded once per mounted client.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  return {
    saved, draft, status, setDraft,
    reload: () => load(new AbortController().signal),
    save() {
      if (!draft) return;
      setStatus("saving");
      client.save(draft, AbortSignal.timeout(10_000)).then((body) => accept(body, "saved")).catch((error: unknown) => {
        if (error instanceof LiveControlSettingsConflict) { setStatus("conflict"); return; }
        report("settings save failed", error);
        setStatus("error");
      });
    },
  };
}
