import type { AccountSwitchPort } from "../ai-accounts/switch-events.js";
import { createChatAccountLimitProducer, type ChatAccountLimitProducer } from "./account-limit-signal.js";
import { readChatSwitchSourceRun } from "./account-switch-run.js";
import type { ChatRepository } from "./repository.js";

export type ChatAccountSwitchPortReader = () => Pick<AccountSwitchPort, "onLimitSignal" | "findPoolMember"> | null;

export interface ChatAccountSwitchBinding {
  /** Passed to the orchestrator at construction. */
  readonly sink: ChatAccountLimitProducer;
  /** WS-15's port is provided after the Chat runtime starts; the returned function unbinds it. */
  bind(port: ChatAccountSwitchPortReader): () => void;
}

/**
 * Startup-injected delivery from the Chat run path to `lifecycle.accountSwitch` (no globals).
 * Until a Studio module binds the port, limit stops are logged and not reported.
 */
export function createChatAccountSwitchBinding(deps: {
  repository: Pick<ChatRepository, "kysely">;
  executorFor?: Parameters<typeof createChatAccountLimitProducer>[0]["executorFor"];
}): ChatAccountSwitchBinding {
  let port: ChatAccountSwitchPortReader | null = null;
  const sink = createChatAccountLimitProducer({
    port: () => port?.() ?? null,
    readRun: (owner, chatId, runId) => readChatSwitchSourceRun(deps.repository.kysely, owner, chatId, runId),
    ...(deps.executorFor ? { executorFor: deps.executorFor } : {}),
  });
  return {
    sink,
    bind(next) {
      port = next;
      return () => { if (port === next) port = null; };
    },
  };
}
