/**
 * Pure derivations for the team side of Control Tower: avatars, role card
 * details, hire suggestions, the setup checklist and the KPI tiles. Shared by
 * components and tests.
 */
import {
  FactoryHarnessSchema,
  type EmployeeStatus, type FactoryEmployee, type FactoryFileSummary, type FactoryHarness, type FactoryMetrics, type FactoryRun,
} from "@matrix-os/contracts/factory/client";
import type { FactoryStatus } from "./client.js";
import { COST_BASIS_LABEL, formatMinutes, formatUsd } from "./model.js";

// ---------------------------------------------------------------------------
// Avatars: deterministic from the name, drawn from the brand hues.

export type AvatarHue = "green" | "teal" | "gold" | "coral" | "blue";
const AVATAR_HUES: readonly AvatarHue[] = ["green", "gold", "blue", "coral", "teal"];

/** FNV-1a over the lowercased, trimmed name: the same name always gets the same hue and pattern. */
function nameHash(name: string): number {
  let hash = 0x811c9dc5;
  for (const char of name.trim().toLowerCase()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // Final avalanche so short names that differ by one letter still spread across hues.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d) >>> 0;
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b) >>> 0;
  return (hash ^ (hash >>> 16)) >>> 0;
}

export interface AvatarSpec {
  initials: string;
  hue: AvatarHue;
  /** Which of the dotted patterns sits behind the initials (0-3). */
  pattern: number;
}

export function avatarSpec(name: string): AvatarSpec {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const initials = words.length >= 2
    ? `${[...words[0]!][0] ?? ""}${[...words[1]!][0] ?? ""}`
    : [...(words[0] ?? "?")].slice(0, 1).join("");
  const hash = nameHash(name);
  return { initials: initials.toUpperCase() || "?", hue: AVATAR_HUES[hash % AVATAR_HUES.length]!, pattern: (hash >>> 8) % 4 };
}

// ---------------------------------------------------------------------------
// Live status, as the roster shows it.

export type PresenceState = "idle" | "working" | "blocked" | "needs_login" | "setting_up" | "unreachable" | "retired";

export const PRESENCE_LABEL: Record<PresenceState, string> = {
  idle: "Idle",
  working: "Working",
  blocked: "Blocked",
  needs_login: "Needs login",
  setting_up: "Setting up",
  unreachable: "Unreachable",
  retired: "Retired",
};

/** `blocked`: working a stage whose run waits for a person. */
export function employeePresence(employee: Pick<FactoryEmployee, "status">, runStatus?: FactoryRun["status"] | null): PresenceState {
  const map: Record<EmployeeStatus, PresenceState> = {
    provisioning: "setting_up", needs_login: "needs_login", ready: "idle", busy: "working", unreachable: "unreachable", retired: "retired",
  };
  const presence = map[employee.status];
  return presence === "working" && (runStatus === "waiting_human" || runStatus === "paused") ? "blocked" : presence;
}

// ---------------------------------------------------------------------------
// Role cards. The role file's front matter carries its description, harness and model.

export interface RoleMeta {
  description: string | null;
  harness: FactoryHarness | null;
  model: string | null;
}

const EMPTY_META: RoleMeta = Object.freeze({ description: null, harness: null, model: null });
const META_VALUE_MAX = 160;

/** Reads `description`, `harness` and `model` from a role file's front matter. Display only; the coordinator validates the file. */
export function parseRoleMeta(content: string): RoleMeta {
  const match = /^---\r?\n([\s\S]{0,8192}?)\r?\n---/.exec(content);
  if (!match) return EMPTY_META;
  const values = new Map<string, string>();
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (pair) values.set(pair[1]!, pair[2]!.replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "").trim().slice(0, META_VALUE_MAX));
  }
  const harness = FactoryHarnessSchema.safeParse(values.get("harness"));
  const model = values.get("model") || null;
  return { description: values.get("description") || null, harness: harness.success ? harness.data : null, model };
}

export const HARNESS_LABEL: Record<FactoryHarness, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", pi: "Pi" };

export function modelLabel(model: string | null): string {
  return !model || model === "default" ? "Default model" : model;
}

// ---------------------------------------------------------------------------
// Hire names.

const NAME_POOL = ["Ada", "Lin", "Rex", "Kai", "Noor", "Iris", "Theo", "Mina", "Otto", "Sana", "Juno", "Ravi", "Elio", "Vera", "Tove", "Omar"] as const;

/** Friendly names not already on the team, starting at a stable offset for the role. */
export function nameSuggestions(taken: readonly string[], roleId: string | null, count = 4): string[] {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  const start = roleId ? nameHash(roleId) % NAME_POOL.length : 0;
  const result: string[] = [];
  for (let index = 0; index < NAME_POOL.length && result.length < count; index += 1) {
    const name = NAME_POOL[(start + index) % NAME_POOL.length]!;
    if (!used.has(name.toLowerCase())) result.push(name);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Setup checklist (owner), from /status and what is loaded.

export type ChecklistStepId = "github" | "factory" | "hire" | "assign";
export interface ChecklistStep { id: ChecklistStepId; done: boolean }

export function setupChecklist(input: {
  status: Pick<FactoryStatus, "integrations" | "localSetup">;
  factories: readonly FactoryFileSummary[];
  employees: readonly FactoryEmployee[];
  runs: readonly FactoryRun[];
}): { steps: ChecklistStep[]; next: ChecklistStepId | null; complete: boolean } {
  const github = input.status.localSetup ? input.status.localSetup.githubToken : input.status.integrations.github;
  const steps: ChecklistStep[] = [
    { id: "github", done: github },
    { id: "factory", done: input.factories.length > 0 },
    { id: "hire", done: input.employees.some((employee) => employee.status !== "retired") },
    { id: "assign", done: input.runs.length > 0 },
  ];
  const next = steps.find((step) => !step.done)?.id ?? null;
  return { steps, next, complete: next === null };
}

// ---------------------------------------------------------------------------
// KPI tiles.

export interface KpiTile { id: string; label: string; value: string | null; detail: string }

export function kpiTiles(metrics: FactoryMetrics | null): KpiTile[] {
  const window = metrics?.windowDays ?? 7;
  // Each known basis is shown on its own: averages on different bases are never summed.
  const costs = metrics?.costPerMergedPr.filter((entry) => entry.basis !== "unknown" && entry.mergedPrs > 0) ?? [];
  return [
    { id: "runs", label: `Runs, ${window} days`, value: metrics && metrics.runs > 0 ? String(metrics.runs) : null, detail: metrics && metrics.runs > 0 ? "ended in the window" : "None yet" },
    {
      id: "clean", label: "Merged clean",
      value: metrics?.mergedCleanRate != null ? `${Math.round(metrics.mergedCleanRate * 100)}%` : null,
      detail: metrics?.mergedCleanRate != null ? "with no rework" : "After the first merge",
    },
    {
      id: "cost", label: "Cost per merged PR", value: costs.length ? costs.map((entry) => formatUsd(entry.costUsd)).join(" · ") : null,
      detail: costs.length ? costs.map((entry) => COST_BASIS_LABEL[entry.basis]).join(" · ") : "After the first merge",
    },
    {
      id: "assign", label: "Assign to PR", value: metrics?.assignToPrMedianMinutes != null ? formatMinutes(metrics.assignToPrMedianMinutes) : null,
      detail: metrics?.assignToPrMedianMinutes != null ? "median" : "After the first PR",
    },
  ];
}
