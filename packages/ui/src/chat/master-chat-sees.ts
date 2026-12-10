/**
 * Counts for the "Sees" row (Figma 5.1 `3060:17209`): computers · projects · agents · connectors, from the Studio
 * host's own sources. A count whose source is absent is omitted, never shown as zero.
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
