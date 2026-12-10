"use client";

import { browserRunsEnabled, ChatBrowserRunsSlot } from "@matrix-os/ui/browser-runs";
import "@matrix-os/ui/browser-runs.css";
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";

/**
 * Web Chat's additive mount for agent browser runs (84.1–84.8). Renders nothing unless `studio_v2`,
 * `studio_v2_ws9` and `browser_agent_runs` are all on.
 */
export function ChatBrowserRunsMount({ chatId, onRetryTurn }: {
  chatId: string | null | undefined;
  /** The Chat's retry-turn action: Retry on a failed run re-runs its turn (84.7). */
  onRetryTurn?: (turnId: string) => Promise<boolean>;
}) {
  const isFlagOn = useShellFlagLookup();
  if (!chatId || !browserRunsEnabled(isFlagOn)) return null;
  return <ChatBrowserRunsSlot chatId={chatId} onRetryTurn={onRetryTurn} />;
}
