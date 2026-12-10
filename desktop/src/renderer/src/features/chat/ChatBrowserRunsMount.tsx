import { browserRunsEnabled, ChatBrowserRunsSlot, type ChatBrowserRetry } from "@matrix-os/ui/browser-runs";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { useBrowserRunsBinding } from "./use-browser-runs-binding";

/**
 * Electron Chat's additive mount for agent browser runs (84.1–84.8). Renders nothing unless `studio_v2`,
 * `studio_v2_ws9` and `browser_agent_runs` are all on.
 */
export function ChatBrowserRunsMount({ chatId, retry }: {
  chatId: string;
  retry?: ChatBrowserRetry;
}) {
  useBrowserRunsBinding();
  const isFlagOn = useDesktopFlagLookup();
  if (!browserRunsEnabled(isFlagOn)) return null;
  return <ChatBrowserRunsSlot chatId={chatId} retry={retry} />;
}
