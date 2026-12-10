import type { StudioComputer, StudioSession, SummaryState } from "./mobile.js";

// The platform's fixed names for Matrix-run computers; people's own names are never rewritten.
const MATRIX_COMPUTER_NAMES: Readonly<Record<string, string>> = {
  "Main Computer": "Main computer",
  "Preview Computer": "Preview computer",
  "Additional Computer": "Additional computer",
  "Own Computer": "Own computer",
};

/** A computer's name as every surface shows it: sentence case for Matrix's fixed names. */
export function computerDisplayName(label: string, kind: string): string {
  return kind === "owned" ? label : MATRIX_COMPUTER_NAMES[label] ?? label;
}

/** The kind on a M/Session row's second line (M2.1 `3215:294`): "matrix-os · shell". */
export function sessionKindLabel(session: Pick<StudioSession, "kind" | "agent">): "chat" | "agent" | "shell" {
  if (session.kind === "chat") return "chat";
  return session.agent ? "agent" : "shell";
}

/** "now", "2m", "1h", "3d": the M2.1 trailing time. */
export function compactAge(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export type SessionTrailingTone = "attention" | "danger" | "muted";

const TRAILING_WORD = { needs_you: "Needs you", done: "Done", failed: "Failed", offline: "Offline", working: "Working", idle: "Idle" } as const;

/**
 * The M2.1 trailing column: a word where the row asks for attention or has
 * stopped, otherwise how long ago it changed. With no time known the status
 * word stays, so the column is never blank.
 */
export function sessionTrailing(session: Pick<StudioSession, "status" | "lastActivityAt">, now: number): { text: string; tone: SessionTrailingTone } {
  switch (session.status) {
    case "needs_you": return { text: TRAILING_WORD.needs_you, tone: "attention" };
    case "failed": return { text: TRAILING_WORD.failed, tone: "danger" };
    case "done":
    case "offline": return { text: TRAILING_WORD[session.status], tone: "muted" };
    default:
      return { text: session.lastActivityAt === undefined ? TRAILING_WORD[session.status] : compactAge(session.lastActivityAt, now), tone: "muted" };
  }
}

/** Studio search: name, agent or project contains the query, ignoring case. */
export function matchesSessionQuery(session: Pick<StudioSession, "name" | "agent" | "project">, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [session.name, session.agent, session.project].some((value) => value?.toLowerCase().includes(needle) ?? false);
}

/** Each answered computer keeps only its matching rows; loading and failed computers stay as they are. */
export function filterSummaryStates(states: Readonly<Record<string, SummaryState>>, query: string): Record<string, SummaryState> {
  if (!query.trim()) return { ...states };
  const filtered: Record<string, SummaryState> = {};
  for (const [id, state] of Object.entries(states)) {
    filtered[id] = state.kind === "ok"
      ? { kind: "ok", summary: { ...state.summary, sessions: state.summary.sessions.filter((session) => matchesSessionQuery(session, query)) } }
      : state;
  }
  return filtered;
}

/** M2.12 (`3216:2452`): a computer whose sessions could not be read, named, with Retry beside it. */
export function computerLoadFailed(label: string): string {
  return `Couldn't load ${label}`;
}

/** The owner's primary computer, else the first online one (Brain, Store and mission control live there). */
export function homeComputer(computers: readonly StudioComputer[]): StudioComputer | null {
  const online = computers.filter((computer) => computer.availability === "available");
  return online.find((computer) => computer.slot === "primary") ?? online[0] ?? null;
}
