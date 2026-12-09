import { BROWSER_RUNS_FLAG, ChatBrowserRunsSlot } from "@matrix-os/ui/browser-runs";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { useBrowserRunsBinding } from "./use-browser-runs-binding";

/** Electron Chat's additive mount for agent browser runs (84.1–84.8); renders nothing while the flag is off. */
export function ChatBrowserRunsMount({ chatId }: { chatId: string }) {
  useBrowserRunsBinding();
  const isFlagOn = useDesktopFlagLookup();
  if (!isFlagOn(BROWSER_RUNS_FLAG)) return null;
  return <ChatBrowserRunsSlot chatId={chatId} />;
}
