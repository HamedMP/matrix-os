import type {
  CanonicalChatModelSelection,
  CanonicalProviderCatalog,
  CanonicalProviderInstanceDescriptor,
  CanonicalProviderOptionDescriptor,
} from "@matrix-os/contracts";

/**
 * Harness and model picker data (Figma 3034:399), derived from the chat admission catalog
 * (`GET /api/chat-providers`): the same catalog the gateway checks a turn against, so a route
 * the picker offers is a route a send can use. Pure; the component adds marks.
 */
export type HarnessMark = "claude" | "codex" | "opencode" | "pi" | "hermes" | "matrix" | "openclaw";

export interface PickerRoute { id: string; label: string; harness: HarnessMark; note?: string; disabled?: boolean }
export interface PickerGroup { label: string; routes: PickerRoute[] }

const HARNESS: Record<string, { mark: HarnessMark; name: string }> = {
  claude_code: { mark: "claude", name: "Claude" },
  codex: { mark: "codex", name: "Codex" },
  opencode: { mark: "opencode", name: "OpenCode" },
  pi: { mark: "pi", name: "Pi" },
  hermes: { mark: "hermes", name: "Hermes" },
  openclaw: { mark: "openclaw", name: "OpenClaw" },
  matrix_pi: { mark: "matrix", name: "Matrix AI" },
  matrix_bot: { mark: "matrix", name: "Matrix AI" },
};

export function harnessOf(driverKind: string): HarnessMark {
  return HARNESS[driverKind]?.mark ?? "matrix";
}
export function harnessName(driverKind: string): string {
  return HARNESS[driverKind]?.name ?? driverKind;
}

const SEP = "\u0001";
export const routeId = (instanceId: string, model: string) => `${instanceId}${SEP}${model}`;
export function parseRouteId(id: string): { instanceId: string; model: string } | null {
  const at = id.indexOf(SEP);
  return at > 0 ? { instanceId: id.slice(0, at), model: id.slice(at + 1) } : null;
}

function unavailableNote(instance: CanonicalProviderInstanceDescriptor): string {
  if (instance.availability === "auth_required" || instance.unavailabilityReason === "authentication_required") return "Sign in to use";
  if (instance.unavailabilityReason === "not_installed") return "Install to use";
  if (instance.availability === "setup_required") return "Set up to use";
  if (instance.unavailabilityReason === "disabled_in_settings") return "Turned off";
  if (instance.connectionState === "credit_required") return "Add credit";
  return "Unavailable";
}

const isMatrix = (instance: CanonicalProviderInstanceDescriptor) => harnessOf(instance.driverKind) === "matrix";

/** Group copy for a harness that runs its built-in free models with no login (OpenCode Zen). */
export const KEYLESS_NOTE = "Free · no sign-in needed";

function groupLabel(instance: CanonicalProviderInstanceDescriptor, keyless: ReadonlySet<string>): string {
  if (isMatrix(instance)) return "Matrix AI";
  const name = harnessName(instance.driverKind);
  if (keyless.has(instance.id) && instance.availability === "available") return `${name} · ${KEYLESS_NOTE}`;
  return instance.connectionLabel ? `${name} · ${instance.connectionLabel}` : name;
}

const KNOWN_OBSERVATION = new Set(["present_unverified", "absent", "unknown"]);
const MAX_INSTANCES = 200;

/**
 * Newer gateways report `localObservation.state: "not_required"` for a harness that needs no sign-in
 * (OpenCode's free models). The contracts this app builds against predate that value and reject the
 * whole catalog, which left the picker on "Loading models". Drop observation states this client does
 * not know (the picker never reads them) and keep which instances are keyless for the copy above.
 */
export function normalizeCatalogWire(raw: unknown): { wire: unknown; keyless: string[] } {
  if (typeof raw !== "object" || raw === null || !("instances" in raw) || !Array.isArray(raw.instances)) return { wire: raw, keyless: [] };
  const keyless: string[] = [];
  const instances = (raw.instances as unknown[]).slice(0, MAX_INSTANCES).map((instance) => {
    if (typeof instance !== "object" || instance === null || !("localObservation" in instance)) return instance;
    const observation = instance.localObservation;
    const state = typeof observation === "object" && observation !== null && "state" in observation ? observation.state : undefined;
    if (typeof state === "string" && KNOWN_OBSERVATION.has(state)) return instance;
    if (state === "not_required" && "id" in instance && typeof instance.id === "string") keyless.push(instance.id);
    const { localObservation: _dropped, ...rest } = instance as Record<string, unknown>;
    return rest;
  });
  return { wire: { ...raw, instances }, keyless };
}

export function pickerGroups(catalog: CanonicalProviderCatalog, { lockedInstanceId, keyless = new Set() }: { lockedInstanceId?: string; keyless?: ReadonlySet<string> } = {}): PickerGroup[] {
  const ordered = [
    ...catalog.instances.filter((instance) => instance.availability === "available"),
    ...catalog.instances.filter((instance) => instance.availability !== "available"),
  ];
  const groups = new Map<string, PickerGroup>();
  for (const instance of ordered) {
    const label = groupLabel(instance, keyless);
    const group = groups.get(label) ?? { label, routes: [] };
    groups.set(label, group);
    const mark = harnessOf(instance.driverKind);
    const runnable = instance.models.filter((model) => model.availability === "available");
    if (instance.availability === "available" && runnable.length > 0) {
      const locked = lockedInstanceId !== undefined && lockedInstanceId !== instance.id;
      for (const model of runnable) {
        group.routes.push({ id: routeId(instance.id, model.id), label: model.displayName, harness: mark, ...(locked ? { disabled: true, note: "New chat" } : {}) });
      }
    } else {
      const rowLabel = isMatrix(instance) ? instance.connectionLabel ?? instance.displayName : harnessName(instance.driverKind);
      if (group.routes.some((route) => route.disabled && route.label === rowLabel)) continue;
      group.routes.push({ id: routeId(instance.id, "-"), label: rowLabel, harness: mark, disabled: true, note: unavailableNote(instance) });
    }
  }
  // A group of only unavailable Matrix AI routes reads as one row.
  const matrix = groups.get("Matrix AI");
  if (matrix && matrix.routes.every((route) => route.disabled) && matrix.routes.length > 1) matrix.routes.splice(1);
  return [...groups.values()];
}

export function instanceById(catalog: CanonicalProviderCatalog, id: string | undefined) {
  return id ? catalog.instances.find((instance) => instance.id === id) : undefined;
}

/** The enum option the composer shows as Effort, if the harness has one. */
export function effortOption(instance: CanonicalProviderInstanceDescriptor): CanonicalProviderOptionDescriptor | undefined {
  return instance.options.find((option) => option.kind === "enum" && /effort|reasoning/i.test(option.id) && (option.values?.length ?? 0) > 0);
}

function optionDefaults(instance: CanonicalProviderInstanceDescriptor) {
  const effort = effortOption(instance);
  const value = effort?.defaultValue ?? effort?.values?.at(-1)?.value;
  return effort && typeof value === "string" ? [{ id: effort.id, value }] : undefined;
}

function runnable(catalog: CanonicalProviderCatalog, selection: Pick<CanonicalChatModelSelection, "instanceId" | "model">) {
  const instance = instanceById(catalog, selection.instanceId);
  return instance?.availability === "available"
    && instance.models.some((model) => model.id === selection.model && model.availability === "available") ? instance : undefined;
}

/** Remembered choice if still runnable, else the first runnable instance's default. */
export function defaultSelection(catalog: CanonicalProviderCatalog, remembered?: CanonicalChatModelSelection): CanonicalChatModelSelection | undefined {
  if (remembered && runnable(catalog, remembered)) return remembered;
  for (const instance of catalog.instances) {
    if (instance.availability !== "available") continue;
    const model = instance.defaultSelection?.model ?? instance.models.find((candidate) => candidate.availability === "available")?.id;
    if (!model) continue;
    const options = instance.defaultSelection?.options ?? optionDefaults(instance);
    return { instanceId: instance.id, model, ...(options ? { options } : {}) };
  }
  return undefined;
}

export function selectionForRoute(catalog: CanonicalProviderCatalog, id: string, current: CanonicalChatModelSelection): CanonicalChatModelSelection | undefined {
  const parsed = parseRouteId(id);
  if (!parsed) return undefined;
  const instance = runnable(catalog, parsed);
  if (!instance) return undefined;
  const options = parsed.instanceId === current.instanceId ? current.options : optionDefaults(instance);
  return { instanceId: parsed.instanceId, model: parsed.model, ...(options ? { options } : {}) };
}

export function modelDisplayName(catalog: CanonicalProviderCatalog | null, model: string): string | undefined {
  if (!catalog) return undefined;
  for (const instance of catalog.instances) {
    const found = instance.models.find((candidate) => candidate.id === model);
    if (found) return found.displayName;
  }
  return undefined;
}

const CODING_HARNESSES = ["claude_code", "codex", "pi", "opencode", "hermes", "openclaw"] as const;

/** One harness's login on a computer (93.5 "Harnesses on this Mac"). */
export interface HarnessLogin { driverKind: string; label: string; tone: "done" | "needs-you" | "info" | "neutral"; ready: boolean; instanceId: string }

export function harnessLogins(catalog: CanonicalProviderCatalog | null, keyless: ReadonlySet<string> = new Set()): HarnessLogin[] {
  if (!catalog) return [];
  return CODING_HARNESSES.flatMap((kind) => {
    const instances = catalog.instances.filter((instance) => instance.driverKind === kind);
    if (instances.length === 0) return [];
    const ready = instances.find((instance) => instance.availability === "available");
    const best = ready ?? instances[0]!;
    const login = ready && keyless.has(ready.id) ? { label: "No sign-in needed", tone: "done" as const }
      : ready ? { label: "Signed in here", tone: "done" as const }
      : best.availability === "auth_required" || best.unavailabilityReason === "authentication_required" ? { label: "Sign in here", tone: "needs-you" as const }
        : best.unavailabilityReason === "not_installed" ? { label: "Not installed", tone: "neutral" as const }
          : { label: "Unavailable", tone: "neutral" as const };
    return [{ driverKind: kind, ...login, ready: Boolean(ready), instanceId: best.id }];
  });
}

/** "Ask before commands" / "Full access": the access row under the composer. */
export const PERMISSION_LABEL: Record<string, string> = {
  supervised: "Ask before commands",
  auto_accept_edits: "Auto-accept edits",
  auto: "Auto",
  full_access: "Full access",
  default: "Default access",
};

/**
 * The access item under the composer. A harness without approvals (OpenCode on QA) still lists
 * "supervised", but nothing can ask: say so instead of promising "Ask before commands".
 */
export function accessContext(access: string, supportsApprovals: boolean): { label: string; title: string } {
  if (access === "supervised" && !supportsApprovals) {
    return { label: "No approvals", title: "This harness can't ask before commands in Studio yet. A command that needs a yes may stall." };
  }
  return { label: PERMISSION_LABEL[access] ?? access, title: "Who approves commands" };
}
