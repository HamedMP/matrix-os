import { z } from "zod/v4";
import { AccountSwitchEventSchema, ExhaustedPromptSchema, RUN_POLICY_MEDIA_TYPE, type AccountSwitchEvent, type ExhaustedPrompt, type NoAccountsChoiceId } from "@matrix-os/contracts/ai-accounts";

/**
 * swarm-stub: @matrix-os/client `accountPool.switches` / `accountPool.exhausted`
 * from WS-2 (follow-up #4193). Reads the switch events and the 5.6b prompts
 * of the computer's gateway, 10 s per request.
 */
export interface AccountEventsClient {
  switches(signal?: AbortSignal): Promise<AccountSwitchEvent[]>;
  exhausted(signal?: AbortSignal): Promise<ExhaustedPrompt[]>;
  choose(eventId: string, choice: NoAccountsChoiceId): Promise<void>;
  undo(eventId: string): Promise<void>;
  resume(eventId: string): Promise<void>;
}

type Fetcher = (path: string, init: RequestInit) => Promise<Response>;
const SwitchesSchema = z.object({ events: z.array(AccountSwitchEventSchema).max(20) });
const PromptsSchema = z.object({ prompts: z.array(ExhaustedPromptSchema).max(20) });

export function createAccountEventsClient(fetcher: Fetcher): AccountEventsClient {
  const timeout = (signal?: AbortSignal) => AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10_000)]);
  const read = async <T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal, accept = "application/json"): Promise<T> => {
    const res = await fetcher(path, { headers: { Accept: accept }, signal: timeout(signal) });
    if (!res.ok) throw new Error(`account_events_${res.status}`);
    return schema.parse(await res.json());
  };
  const post = async (path: string, body: unknown) => {
    const res = await fetcher(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: timeout(),
    });
    if (!res.ok) throw new Error(`account_events_${res.status}`);
  };
  return {
    switches: async (signal) => (await read("/api/ai/accounts/switches", SwitchesSchema, signal, RUN_POLICY_MEDIA_TYPE)).events,
    exhausted: async (signal) => (await read("/api/ai/accounts/exhausted", PromptsSchema, signal)).prompts,
    choose: (eventId, choice) => post(`/api/ai/accounts/exhausted/${encodeURIComponent(eventId)}/choice`, { choice }),
    undo: (eventId) => post(`/api/ai/accounts/switches/${encodeURIComponent(eventId)}/undo`, {}),
    resume: (eventId) => post(`/api/ai/accounts/switches/${encodeURIComponent(eventId)}/resume`, {}),
  };
}
