import { useMemo } from "react";
import { AccountSwitchEventSchema, ExhaustedPromptSchema, RUN_POLICY_MEDIA_TYPE } from "@matrix-os/contracts/ai-accounts";
import { AccountEventsHost, type AccountEventsClient } from "@matrix-os/ui/ai-accounts";
import { z } from "zod/v4";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { useStudioLifecycleEnabled } from "./studio-lifecycle-flag";

const SwitchesSchema = z.object({ events: z.array(AccountSwitchEventSchema).max(20) });
const PromptsSchema = z.object({ prompts: z.array(ExhaustedPromptSchema).max(20) });
const HARNESS_LABELS: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex" };

/** Electron transport for switch events and 5.6b prompts (swarm-stub for WS-2, follow-up #4193). */
export function createDesktopAccountEventsClient(api: ApiClient): AccountEventsClient {
  const options = { timeoutMs: 10_000, cache: "no-store" as const };
  return {
    switches: async (signal) => SwitchesSchema.parse(await api.get("/api/ai/accounts/switches", { ...options, headers: { accept: RUN_POLICY_MEDIA_TYPE }, ...(signal ? { signal } : {}) })).events,
    exhausted: async (signal) => PromptsSchema.parse(await api.get("/api/ai/accounts/exhausted", { ...options, ...(signal ? { signal } : {}) })).prompts,
    choose: async (eventId, choice) => { await api.post(`/api/ai/accounts/exhausted/${encodeURIComponent(eventId)}/choice`, { choice }, options); },
    undo: async (eventId) => { await api.post(`/api/ai/accounts/switches/${encodeURIComponent(eventId)}/undo`, {}, options); },
    resume: async (eventId) => { await api.post(`/api/ai/accounts/switches/${encodeURIComponent(eventId)}/resume`, {}, options); },
  };
}

/**
 * Electron Desktop · the 5.6 switch toast and the 5.6b dialog (spec 2792
 * LC-19), shown while the lifecycle flag is on and a computer is connected.
 */
export function DesktopAccountEventsGate() {
  const enabled = useStudioLifecycleEnabled();
  const api = useConnection((state) => (state.status === "signed-in" ? state.api : null));
  const client = useMemo(() => (api ? createDesktopAccountEventsClient(api) : null), [api]);
  if (!enabled || !client) return null;
  return <AccountEventsHost client={client} harnessLabel={(harness) => HARNESS_LABELS[harness] ?? harness} />;
}
