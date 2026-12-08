import { StudioComputerSummarySchema, type StudioComputerSummary } from "@matrix-os/contracts/studio";
import { terminalRefKey, type TerminalAgentStatusSource } from "../terminal-agent/status-source.js";

/** The tab fields the summary reads; the terminal runtime owns the full shape. */
export interface SummaryWorkspace {
  tabs: ReadonlyArray<{ id: string; status: string; accessScope?: string }>;
  id: string;
}

export interface StudioSummaryDeps {
  terminalWorkspaces: { listWorkspaces(): Promise<ReadonlyArray<SummaryWorkspace>> };
  terminalEvents: Pick<TerminalAgentStatusSource, "list">;
  version: string;
  now?: () => number;
}

export type StudioSummaryResult = { ok: true; summary: StudioComputerSummary } | { ok: false; error: "unavailable" };

const cap = (n: number) => Math.min(10_000, n);

/**
 * `studio.computerSummary` (spec 2781 §5): counts derived from the computer's terminal workspaces and the
 * agent-status source. No table, no cache; the revision is the derivation time in ms, so a later
 * answer always carries a higher revision. Failures return a generic `unavailable` and log the cause.
 */
// swarm-stub: registration as an APP_OS_OPERATIONS entry + PUBLIC_API_BINDINGS line (grantableTo ["token"],
// scope computers.read) lands through the WS-2 contract PR once ENG-635 is on main.
export function createStudioSummaryHandler(deps: StudioSummaryDeps): () => Promise<StudioSummaryResult> {
  const now = deps.now ?? Date.now;
  let lastRevision = 0;
  return async () => {
    try {
      const [workspaces, statuses] = await Promise.all([deps.terminalWorkspaces.listWorkspaces(), deps.terminalEvents.list()]);
      let total = 0;
      let working = 0;
      let needsYou = 0;
      let failed = 0;
      for (const workspace of workspaces) {
        for (const tab of workspace.tabs) {
          if (tab.accessScope !== undefined && tab.accessScope !== "owner") continue;
          if (tab.status === "failed") { failed += 1; continue; }
          if (tab.status === "exited") continue;
          total += 1;
          const status = statuses.get(terminalRefKey({ workspaceId: workspace.id, tabId: tab.id }))?.status;
          if (status === "working") working += 1;
          else if (status === "blocked") needsYou += 1;
          else if (status === "error") failed += 1;
        }
      }
      const at = now();
      lastRevision = Math.max(lastRevision + 1, at);
      const summary = StudioComputerSummarySchema.parse({
        revision: lastRevision,
        generatedAt: new Date(at).toISOString(),
        terminals: { total: cap(total), working: cap(working), needsYou: cap(needsYou), failed: cap(failed) },
        chats: { working: 0, needsYou: 0 },
        ports: 0,
        version: deps.version.replace(/[^0-9A-Za-z.+_-]/g, "").slice(0, 64),
      });
      return { ok: true, summary };
    } catch (error: unknown) {
      console.warn("[studio] computer summary failed:", error instanceof Error ? error.name : "UnknownError");
      return { ok: false, error: "unavailable" };
    }
  };
}
