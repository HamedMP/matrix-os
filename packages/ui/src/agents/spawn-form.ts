import { SpawnRequestSchema, type SpawnHarness, type SpawnRequest, type SpawnTarget } from "@matrix-os/contracts/agents-orchestration";
import { randomRequestId } from "./request-id.js";

/** The picker's state (80.1). Defaults are the progressive-disclosure ones: background, outlives, recoverable. */
export interface SpawnFormState {
  target: SpawnTarget;
  harness: SpawnHarness;
  name: string;
  labels: string[];
  cwd: string;
  task: string;
  background: boolean;
  endWithParent: boolean;
  keep: boolean;
  pinSide: boolean;
}

export const SPAWN_HARNESSES: ReadonlyArray<{ id: SpawnHarness; label: string }> = [
  { id: "claude", label: "Claude Code" }, { id: "codex", label: "Codex" }, { id: "opencode", label: "OpenCode" },
  { id: "pi", label: "Pi" }, { id: "agy", label: "Antigravity" }, { id: "hermes", label: "Hermes" }, { id: "shell", label: "Shell" },
];

export const SPAWN_TARGETS: ReadonlyArray<{ id: SpawnTarget; label: string; shortcut?: string }> = [
  { id: "split_right", label: "Split right", shortcut: "Mod+D" },
  { id: "split_below", label: "Split below", shortcut: "Mod+Shift+D" },
  { id: "tab", label: "New tab", shortcut: "Mod+T" },
  { id: "space", label: "New space" },
  { id: "computer", label: "Computer…" },
];

export function defaultSpawnForm(target: SpawnTarget = "split_right"): SpawnFormState {
  return { target, harness: "claude", name: "", labels: [], cwd: "", task: "", background: true, endWithParent: false, keep: true, pinSide: false };
}

/** `key=value` or a bare tag (stored as `tag=""`): label keys follow the terminal label rule. */
export function parseLabel(text: string): [string, string] | null {
  const trimmed = text.trim().toLowerCase();
  const [key, ...rest] = trimmed.split("=");
  const value = rest.join("=");
  if (!key || !/^[a-z][a-z0-9_.-]{0,62}$/.test(key) || value.length > 256) return null;
  return [key, value];
}

/**
 * Builds the validated request, or the first field that is wrong. A retry of the same
 * submission passes the `clientRequestId` it used before: the server then returns the agent
 * the first try made instead of starting a second one.
 */
export function spawnRequestFrom(state: SpawnFormState, parentNodeId?: string, clientRequestId: string = randomRequestId()): { ok: true; request: SpawnRequest } | { ok: false; field: "name" | "labels" | "cwd" | "target" } {
  if (state.target === "computer") return { ok: false, field: "target" };
  const labels: Record<string, string> = {};
  for (const label of state.labels) {
    const parsed = parseLabel(label);
    if (!parsed) return { ok: false, field: "labels" };
    labels[parsed[0]] = parsed[1];
  }
  const parsed = SpawnRequestSchema.safeParse({
    target: state.target, harness: state.harness, name: state.name.trim(), labels,
    ...(state.cwd.trim() ? { cwd: state.cwd.trim().replace(/^~\/?/, "") || "." } : {}),
    ...(state.task.trim() ? { task: state.task.trim() } : {}),
    background: state.background, lifetime: state.endWithParent ? "end_with_parent" : "outlive", keep: state.keep, pinSide: state.pinSide,
    ...(parentNodeId ? { parentNodeId } : {}),
    clientRequestId,
  });
  if (!parsed.success) {
    const path = String(parsed.error.issues[0]?.path[0] ?? "name");
    return { ok: false, field: path === "labels" ? "labels" : path === "cwd" ? "cwd" : "name" };
  }
  return { ok: true, request: parsed.data };
}
