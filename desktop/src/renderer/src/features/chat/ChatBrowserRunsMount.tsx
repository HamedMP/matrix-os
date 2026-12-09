import { BROWSER_RUNS_FLAG, ChatBrowserRunsSlot } from "@matrix-os/ui/browser-runs";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";

/** Electron Chat's additive mount for agent browser runs (84.1–84.8); renders nothing while the flag is off. */
export function ChatBrowserRunsMount({ chatId }: { chatId: string }) {
  const isFlagOn = useDesktopFlagLookup();
  if (!isFlagOn(BROWSER_RUNS_FLAG)) return null;
  return <ChatBrowserRunsSlot chatId={chatId} />;
}
