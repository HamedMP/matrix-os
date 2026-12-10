import type { ChatMasterScope } from "@matrix-os/contracts";

/**
 * Counts for the "Sees" row (Figma 5.1 `3060:17209`): computers · projects · agents, from the Studio host's own
 * sources. A count whose source is absent is omitted, never shown as zero. Connectors show by name instead
 * (`masterChatConnectorChips`); the `connectors` and `tools` counts remain for `MasterChatHeader`.
 */
export interface MasterChatSees { computers?: number; projects?: number; agents?: number; connectors?: number; tools?: number }

const SEES_LABELS: ReadonlyArray<[keyof MasterChatSees, string, string]> = [
  ["computers", "computer", "computers"],
  ["projects", "project", "projects"],
  ["agents", "agent", "agents"],
  ["connectors", "connector", "connectors"],
  ["tools", "connected tool", "connected tools"],
];

export function masterChatSeesItems(sees: MasterChatSees): string[] {
  return SEES_LABELS.flatMap(([key, one, many]) => {
    const value = sees[key];
    return value === undefined || !Number.isSafeInteger(value) || value < 0 ? [] : [`${value} ${value === 1 ? one : many}`];
  });
}

/** The host's `useStudioConnectors` state (WS-2): display-ready names, scope in the master chat scope format. */
export interface MasterChatConnectors {
  status: "idle" | "loading" | "ready" | "error";
  connectors: readonly { id: string; name: string; scope: string }[];
}

export interface MasterChatSeesChip { key: string; label: string; title?: string }

/** Named connector chips before the rest fold into one "+N" chip. */
const MAX_CONNECTOR_CHIPS = 3;
const UNAVAILABLE: MasterChatSeesChip = { key: "connectors-unavailable", label: "Connectors unavailable" };

/**
 * The Sees row's connector chips (Figma 5.1 Context row `3060:17586`): one per connector by name ("Linear · ENG",
 * "GitHub"), the first three then "+N" naming the rest. The global master sees every connector; a scoped master sees
 * account-wide ones and its own scope's. Nothing until loaded or with none; names that loaded survive a partial
 * failure, and fixed copy (never the error) stands in when nothing did.
 */
export function masterChatConnectorChips(state: MasterChatConnectors | undefined, scope: ChatMasterScope): MasterChatSeesChip[] {
  if (!state || state.status === "idle" || state.status === "loading") return [];
  const visible = state.connectors.filter((connector) => scope === "global" || connector.scope === "global" || connector.scope === scope);
  if (visible.length === 0) return state.status === "error" ? [UNAVAILABLE] : [];
  const chips: MasterChatSeesChip[] = visible.slice(0, MAX_CONNECTOR_CHIPS).map((connector) => ({ key: connector.id, label: connector.name }));
  const rest = visible.slice(MAX_CONNECTOR_CHIPS);
  if (rest.length > 0) chips.push({ key: "connectors-more", label: `+${rest.length}`, title: rest.map((connector) => connector.name).join(", ") });
  return chips;
}
