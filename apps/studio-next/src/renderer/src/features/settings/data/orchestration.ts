import type { InstalledAgent } from "./prefs-api";

export interface CoverageHarness { id: string; name: string; installed: boolean }
export interface CoverageResult {
  /** Computers whose harness list answered (each runs the Matrix runtime that ships the orchestration skill). */
  computers: number;
  harnesses: CoverageHarness[];
}

/** Harnesses a coordinator can start, in 13.1's order; others the gateway lists follow. */
const ORDER = ["claude", "codex", "opencode", "pi", "hermes", "gemini", "antigravity"];

/** Merges each computer's `/api/agents` into one coverage row per harness: installed on any computer. */
export function agentCoverage(results: ReadonlyArray<PromiseSettledResult<readonly InstalledAgent[]>>): CoverageResult {
  const byId = new Map<string, CoverageHarness>();
  let computers = 0;
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    computers += 1;
    for (const agent of result.value) {
      const known = byId.get(agent.id);
      byId.set(agent.id, { id: agent.id, name: known?.name ?? agent.displayName, installed: Boolean(known?.installed) || agent.installed });
    }
  }
  if (computers === 0) throw new Error("no computer answered");
  const rank = (id: string) => { const at = ORDER.indexOf(id); return at === -1 ? ORDER.length : at; };
  return { computers, harnesses: [...byId.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name)) };
}
