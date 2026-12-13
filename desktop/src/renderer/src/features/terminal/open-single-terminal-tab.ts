import { toast } from "sonner";
import { invoke } from "../../lib/operator";
import { localSessionName } from "../terminal-window/use-local-terminals";
import type { LocalTerminalAgent } from "../../../../shared/local-terminals";
import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useTabs } from "../../stores/tabs";

/**
 * Creates one terminal session on the current computer and opens it as a single terminal tab (Studio's New
 * terminal, D42 / Figma 3b.1). Without a connection, or when the create fails, it opens the Terminals tab,
 * which shows the failure and its retry. Lives with the terminal features so the Studio view stays free of
 * connection and session store reads (D14 view-import ratchet).
 */
export interface OpenTerminalOptions {
  /**
   * Asked when the session is ready, just before its tab opens. True when the user has moved on (switched
   * tabs while the terminal started): the tab then opens behind the one they chose instead of taking over.
   */
  background?: () => boolean;
  onCreated?: (address: string) => void;
}

/** One store update either way: a background open never makes the late terminal active, even briefly. */
function openTerminalTab(spec: Parameters<ReturnType<typeof useTabs.getState>["openTab"]>[0], options: OpenTerminalOptions): void {
  if (options.background?.()) useTabs.getState().openTabInBackground(spec);
  else useTabs.getState().openTab(spec);
}

export function openExistingStudioTerminalTab(sessionName: string, titleHint?: string): void {
  const session = useShellSessions.getState().sessions.find(({ name }) => name === sessionName);
  openTerminalTab({ kind: "terminal", title: session?.subtitle ?? titleHint ?? "Terminal", sessionName }, {});
}

export async function openSingleTerminalTab(options: OpenTerminalOptions = {}): Promise<boolean> {
  const generation = captureRuntimeGeneration();
  const api = useConnection.getState().api;
  let created: Awaited<ReturnType<ReturnType<typeof useShellSessions.getState>["create"]>> = null;
  if (api) {
    try {
      created = await useShellSessions.getState().create(api, { inventoryRefresh: "background" });
    } catch (error) {
      console.warn("[terminal] new terminal failed:", error instanceof Error ? error.name : typeof error);
    }
  }
  if (!isCurrentRuntimeGeneration(generation)) return false;
  // The tab shows the session's display name; `name` is the workspace-scoped id (tws_…:tab).
  if (created) options.onCreated?.(created.name);
  if (created) openTerminalTab({ kind: "terminal", title: created.subtitle ?? "Terminal", sessionName: created.name }, options);
  else openTerminalTab({ kind: "terminals", title: "Terminal" }, options);
  return true;
}

/**
 * Starts a terminal through this device's core and opens it as a single terminal tab (item 15): This computer
 * (`machine` omitted: a login shell in the desktop home) or a named SSH machine the core added. It never falls
 * back to the Matrix computer; a failed start says so and offers Try again on the same machine.
 * Resolves true when a tab opened.
 */
/** Tab titles for an agent started on This computer (Figma 25.1's names). */
const LOCAL_AGENT_TITLES: Record<LocalTerminalAgent, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi" };

/** `agent` starts that coding agent instead of a shell (25.1 chooser); not with `machine`. */
export async function openLocalTerminalTab(machine?: string, options: OpenTerminalOptions & { agent?: LocalTerminalAgent; checkoutPath?: string } = {}): Promise<boolean> {
  const agent = machine ? undefined : options.agent;
  try {
    const result = await invoke("local-terminal:create", { cols: 100, rows: 30, ...(machine ? { machine } : {}), ...(agent ? { agent } : {}), ...(options.checkoutPath ? {checkoutPath: options.checkoutPath} : {}) });
    if (result.status === "ready") {
      options.onCreated?.(result.id);
      openTerminalTab({ kind: "terminal", title: machine ?? (agent ? LOCAL_AGENT_TITLES[agent] : "Terminal"), sessionName: localSessionName(result.id) }, options);
      return true;
    }
  } catch (error: unknown) {
    console.warn("[terminal] local terminal start failed:", error instanceof Error ? error.name : "UnknownError");
  }
  toast.error(machine ? `Couldn't start a terminal on ${machine}.` : "Couldn't start a terminal on this computer.", {
    action: { label: "Try again", onClick: () => { void openLocalTerminalTab(machine, options); } },
  });
  return false;
}
