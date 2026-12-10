/**
 * DESIGN FIXTURE (dev builds only, `?fixture=figma`): the ECONNREFUSED search drawn in Figma 3c.5
 * `3039:6278`. Never shown with live data.
 */
import type { TerminalSearchHit } from "@matrix-os/contracts/terminal-search";
import type { ComputerAnswer } from "./model";

const at = "2026-12-10T10:00:00.000Z";
function hit(tabId: string, name: string, agent: string | undefined, space: string, number: number, status: TerminalSearchHit["entry"]["status"], lineNumber: number, line: string, before: string[], after: string[]): TerminalSearchHit {
  return {
    entry: { ref: { workspaceId: "tws_fixture", tabId }, name, space, number, localAddress: `${space}/${number}`, status, statusAt: at, cwd: "~/projects", updatedAt: at, ...(agent ? { agent } : {}) },
    lineNumber, line, before, after,
  };
}

export const FIXTURE_QUERY = "ECONNREFUSED";

export const FIXTURE_ANSWERS: Record<string, ComputerAnswer> = {
  "build-server": { state: "ok", partial: false, hits: [
    hit("tt_deploy", "deploy-check", "claude", "matrix-os-site", 2, "error", 1284, "Error: connect ECONNREFUSED 10.0.0.12:5432 (postgres)",
      ["$ bun run db:migrate", "Connecting to postgres…", "retry 3/3"], ["    at TCPConnectWrap.afterConnect", "error: script \"db:migrate\" exited with 1"]),
  ] },
  primary: { state: "ok", partial: false, hits: [
    hit("tt_fixci", "fix-ci", "claude", "matrix-os", 1, "working", 311, "└ gateway: retrying after ECONNREFUSED on :4000", ["Running tests again…"], []),
    hit("tt_dev", "dev server", undefined, "matrix-os", 4, "idle", 88, "[vite] proxy error ECONNREFUSED /api/os-view-state", [], []),
  ] },
  "this-mac": { state: "ok", partial: false, hits: [
    hit("tt_soak", "api-soak", "shell", "kiki", 1, "exited", 9031, "curl: (7) ECONNREFUSED localhost:8787", [], []),
  ] },
};

export const FIXTURE_COMPUTERS = [
  { slot: "primary", label: "Main computer" },
  { slot: "this-mac", label: "This Mac" },
  { slot: "build-server", label: "build-server" },
] as const;
