/** Counts for the "Sees" row. A count whose source is absent is omitted, never shown as zero. */
export interface MasterChatSees { computers?: number; projects?: number; agents?: number; tools?: number }

const SEES_LABELS: ReadonlyArray<[keyof MasterChatSees, string, string]> = [
  ["computers", "computer", "computers"],
  ["projects", "project", "projects"],
  ["agents", "agent", "agents"],
  ["tools", "connected tool", "connected tools"],
];

export function masterChatSeesItems(sees: MasterChatSees): string[] {
  return SEES_LABELS.flatMap(([key, one, many]) => {
    const value = sees[key];
    return value === undefined ? [] : [`${value} ${value === 1 ? one : many}`];
  });
}
