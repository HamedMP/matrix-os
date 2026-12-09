"use client";

import { BROWSER_RUNS_FLAG, ChatBrowserRunsSlot } from "@matrix-os/ui/browser-runs";
import "@matrix-os/ui/browser-runs.css";
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";

/** Web Chat's additive mount for agent browser runs (84.1–84.8); renders nothing while the flag is off. */
export function ChatBrowserRunsMount({ chatId }: { chatId: string | null | undefined }) {
  const isFlagOn = useShellFlagLookup();
  if (!chatId || !isFlagOn(BROWSER_RUNS_FLAG)) return null;
  return <ChatBrowserRunsSlot chatId={chatId} />;
}
