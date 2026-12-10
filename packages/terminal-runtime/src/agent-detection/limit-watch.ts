import { createHash } from "node:crypto";
import { detectAgentLimit, type AgentLimitObservation } from "./limit-screen.js";

/**
 * Bounded limit-screen reads (spec 2772 limit producer). Only claude/codex agents that
 * stopped working are read, at most once per terminal per interval and a few per
 * pass; a terminal shows the verdict of its last read in between. An episode keeps one
 * id while its limit message stays on screen, and ends when the message clears or the
 * agent works again.
 */
export interface AgentLimitCandidate {
  address: string;
  agent: string | null;
  working: boolean;
}

export interface AgentLimitEpisode extends AgentLimitObservation {
  /** UUID-shaped, stable for the episode; derived from the terminal and the message. */
  episodeId: string;
  observedAtMs: number;
}

const LIMIT_AGENTS = new Set(["claude", "claude-code", "codex"]);
const DEFAULT_MIN_INTERVAL_MS = 10_000;
const DEFAULT_MAX_READS_PER_PASS = 8;
const MAX_TRACKED = 1_024;

interface Tracked {
  lastReadMs: number;
  episode: AgentLimitEpisode | null;
}

function episodeIdOf(address: string, observation: AgentLimitObservation, nowMs: number): string {
  // The reset instant tells two episodes with the same words apart (a daily "resets 12am").
  const anchor = observation.resetsAt ?? new Date(nowMs).toISOString().slice(0, 10);
  const hex = createHash("sha256").update(`${address}\n${observation.line}\n${anchor}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function createAgentLimitWatch(options: {
  read: (address: string) => Promise<string>;
  now?: () => number;
  minIntervalMs?: number;
  maxReadsPerPass?: number;
  timeZone?: string;
}) {
  const now = options.now ?? Date.now;
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const maxReads = options.maxReadsPerPass ?? DEFAULT_MAX_READS_PER_PASS;
  const tracked = new Map<string, Tracked>();

  return {
    async observe(candidates: readonly AgentLimitCandidate[]): Promise<Map<string, AgentLimitEpisode>> {
      const result = new Map<string, AgentLimitEpisode>();
      const present = new Set(candidates.map((candidate) => candidate.address));
      for (const address of tracked.keys()) if (!present.has(address)) tracked.delete(address);
      let reads = 0;
      for (const candidate of candidates) {
        if (!candidate.agent || !LIMIT_AGENTS.has(candidate.agent)) continue;
        const state = tracked.get(candidate.address);
        // Working again: the limit is over (or never was); a later screen starts anew.
        if (candidate.working) {
          if (state) state.episode = null;
          continue;
        }
        const nowMs = now();
        const due = !state || nowMs - state.lastReadMs >= minIntervalMs;
        if (!due || reads >= maxReads) {
          if (state?.episode) result.set(candidate.address, state.episode);
          continue;
        }
        if (!state && tracked.size >= MAX_TRACKED) continue;
        reads += 1;
        const next: Tracked = state ?? { lastReadMs: nowMs, episode: null };
        next.lastReadMs = nowMs;
        tracked.set(candidate.address, next);
        let screen: string;
        try {
          screen = await options.read(candidate.address);
        } catch (error: unknown) {
          // A terminal that vanished or a slow core: no verdict this pass, retry next interval.
          console.warn("[terminal-runtime] limit screen read failed", error instanceof Error ? error.name : "unknown_error");
          next.lastReadMs = nowMs - minIntervalMs;
          continue;
        }
        const observation = detectAgentLimit(screen, {
          agent: candidate.agent, nowMs, ...(options.timeZone ? { timeZone: options.timeZone } : {}),
        });
        if (!observation) {
          next.episode = null;
          continue;
        }
        next.episode = next.episode && next.episode.line === observation.line
          ? { ...next.episode, observedAtMs: nowMs }
          : { ...observation, episodeId: episodeIdOf(candidate.address, observation, nowMs), observedAtMs: nowMs };
        result.set(candidate.address, next.episode);
      }
      return result;
    },
    tracked(): number {
      return tracked.size;
    },
  };
}
