import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";
import { useTabs } from "../../stores/tabs";

/**
 * Creates one terminal session on the current computer and opens it as a single terminal tab (Studio's New
 * terminal, D42 / Figma 3b.1). Without a connection, or when the create fails, it opens the Terminals tab,
 * which shows the failure and its retry. Lives with the terminal features so the Studio view stays free of
 * connection and session store reads (D14 view-import ratchet).
 */
export async function openSingleTerminalTab(): Promise<void> {
  const api = useConnection.getState().api;
  let created: Awaited<ReturnType<ReturnType<typeof useShellSessions.getState>["create"]>> = null;
  if (api) {
    try {
      created = await useShellSessions.getState().create(api);
    } catch (error) {
      console.warn("[terminal] new terminal failed:", error instanceof Error ? error.name : typeof error);
    }
  }
  // The tab shows the session's display name; `name` is the workspace-scoped id (tws_…:tab).
  if (created) useTabs.getState().openTab({ kind: "terminal", title: created.subtitle ?? "Terminal", sessionName: created.name });
  else useTabs.getState().openTab({ kind: "terminals", title: "Terminal" });
}
