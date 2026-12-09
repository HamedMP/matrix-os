// The screen-manifest fallback, bounded (spec 2772 agent-status S4): only agents
// that never reported OSC 7501, at most one screen read per terminal per
// interval and a few reads per pass, only the bottom of the screen, and Herdr's
// pending-idle rule so a spinner gap does not flicker the status to idle.
import { identifyAgent } from "@matrix-os/contracts/terminal-agent-status";
import { compileAgentManifests, detectAgentScreen, type AgentScreenDetection, type CompiledAgentManifests } from "./engine.js";
import { HERDR_AGENT_MANIFESTS } from "./manifests.generated.js";

export interface ScreenFallbackCandidate {
  address: string;
  /** The agent in front, as identified from the foreground process; null for none. */
  agent: string | null;
  /** The terminal's OSC title. */
  title: string;
  /** herdr-core `reported`: the program has spoken 7501 at least once. */
  reported: boolean;
}

/** A title rule this strong decides without reading the screen (Herdr's title spinners). */
const TITLE_DECIDES_PRIORITY = 1_000;
const MAX_SCREEN_LINES = 64;
const MAX_SCREEN_CHARS = 8 * 1024;
/** Idle reads in a row needed to leave working (Herdr: 3 at 100 ms; here reads are seconds apart). */
const IDLE_CONFIRMATIONS = 2;
const MAX_TRACKED = 1_024;

interface Tracked {
  readAt: number;
  screen: string;
  published: AgentScreenDetection | null;
  idleStreak: number;
}

let compiledManifests: CompiledAgentManifests | null = null;
function manifests(): CompiledAgentManifests {
  compiledManifests ??= compileAgentManifests(HERDR_AGENT_MANIFESTS);
  return compiledManifests;
}

function bottom(text: string): string {
  const lines = text.split("\n");
  const tail = lines.slice(-MAX_SCREEN_LINES).join("\n");
  return tail.length > MAX_SCREEN_CHARS ? tail.slice(-MAX_SCREEN_CHARS) : tail;
}

export function createAgentScreenFallback(options: {
  read(address: string): Promise<string>;
  now?: () => number;
  minIntervalMs?: number;
  maxReadsPerPass?: number;
}) {
  const now = options.now ?? Date.now;
  const minIntervalMs = options.minIntervalMs ?? 2_000;
  const maxReadsPerPass = options.maxReadsPerPass ?? 32;
  const tracked = new Map<string, Tracked>();

  const settle = (entry: Tracked | undefined, next: AgentScreenDetection | null): { published: AgentScreenDetection | null; idleStreak: number } => {
    const previous = entry?.published ?? null;
    if (next?.skipStateUpdate) return { published: previous, idleStreak: entry?.idleStreak ?? 0 };
    const leavingWork = previous?.state === "working" && (next === null || next.state === "idle") && !next?.visibleBlocker;
    if (!leavingWork) return { published: next, idleStreak: 0 };
    const streak = (entry?.idleStreak ?? 0) + 1;
    return streak >= IDLE_CONFIRMATIONS ? { published: next, idleStreak: 0 } : { published: previous, idleStreak: streak };
  };

  return {
    /** Verdicts by address for the candidates that qualify; others are absent. */
    async detect(candidates: readonly ScreenFallbackCandidate[]): Promise<Map<string, AgentScreenDetection>> {
      const results = new Map<string, AgentScreenDetection>();
      const live = new Set<string>();
      let reads = 0;
      for (const candidate of candidates) {
        const agent = identifyAgent(candidate.agent);
        if (candidate.reported || !agent || !manifests().agents.has(agent)) continue;
        live.add(candidate.address);
        const entry = tracked.get(candidate.address);
        const byTitle = detectAgentScreen(manifests(), agent, { screen: "", oscTitle: candidate.title });
        let screen = entry?.screen ?? "";
        let readAt = entry?.readAt ?? Number.NEGATIVE_INFINITY;
        if (!(byTitle && byTitle.priority >= TITLE_DECIDES_PRIORITY)
          && now() - readAt >= minIntervalMs && reads < maxReadsPerPass) {
          reads += 1;
          try {
            screen = bottom(await options.read(candidate.address));
            readAt = now();
          } catch (error: unknown) {
            console.warn("[terminal-runtime] agent screen read failed", error instanceof Error ? error.name : "unknown_error");
            continue;
          }
        }
        const detection = byTitle && byTitle.priority >= TITLE_DECIDES_PRIORITY
          ? byTitle
          : detectAgentScreen(manifests(), agent, { screen, oscTitle: candidate.title });
        const settled = settle(entry, detection);
        tracked.delete(candidate.address);
        tracked.set(candidate.address, { readAt, screen, ...settled });
        if (settled.published && settled.published.state !== "unknown") results.set(candidate.address, settled.published);
      }
      for (const address of tracked.keys()) if (!live.has(address)) tracked.delete(address);
      while (tracked.size > MAX_TRACKED) {
        const oldest = tracked.keys().next().value;
        if (oldest === undefined) break;
        tracked.delete(oldest);
      }
      return results;
    },
    size: () => tracked.size,
  };
}
