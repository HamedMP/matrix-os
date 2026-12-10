import type { SpawnHarness, SpawnTarget } from "@matrix-os/contracts/agents-orchestration";

/** The agents 80.1 offers, in the Figma order (Antigravity per ENG-731; Shell is a plain terminal). */
export const SPAWN_HARNESS_OPTIONS: ReadonlyArray<{ value: SpawnHarness; label: string }> = [
  { value: "claude", label: "Claude Code" },
  { value: "codex", label: "Codex" },
  { value: "opencode", label: "OpenCode" },
  { value: "pi", label: "Pi" },
  { value: "agy", label: "Antigravity" },
  { value: "hermes", label: "Hermes" },
  { value: "shell", label: "Shell" },
];

const LABEL_KEY = /^[a-z][a-z0-9_.-]{0,62}$/;

/**
 * Label chips ("frontend", "ENG-812") become gateway labels: lower-case keys with an empty value.
 * Chips that can't be a key are dropped; at most 32.
 */
export function labelsFromChips(chips: readonly string[]): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const chip of chips) {
    const key = chip.trim().toLowerCase().replace(/\s+/g, "-");
    if (!LABEL_KEY.test(key)) continue;
    if (Object.keys(labels).length >= 32) break;
    labels[key] = "";
  }
  return labels;
}

export const validSpawnName = (name: string): boolean => name.length >= 1 && name.length <= 64 && !/[\u0000-\u001f\u007f]/.test(name);

/** Where the renderer puts the new terminal: beside the parent pane, or a tab of its own. */
export function placementFor(target: SpawnTarget, sameComputerPane: boolean): "right" | "down" | "tab" {
  if (sameComputerPane && target === "split_right") return "right";
  if (sameComputerPane && target === "split_below") return "down";
  return "tab";
}

/** One id per dialog: a double click or a retry after a timeout spawns once (the gateway replays). */
export function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `spn_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
