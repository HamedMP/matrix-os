import { masterChatHeadline, type ChatMasterScope } from "@matrix-os/contracts";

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

/** Frame 5.1 (3060:17209) header: what this master chat can see. */
export function MasterChatHeader({ scope, refLabel, sees = {} }: { scope: ChatMasterScope; refLabel?: string; sees?: MasterChatSees }) {
  const items = masterChatSeesItems(sees);
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3 py-2" data-testid="master-chat-header">
      <div className="truncate text-sm font-medium" style={{ color: "var(--text-primary)" }}>{masterChatHeadline(scope, refLabel)}</div>
      {items.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }} aria-label="Sees">
          <span>Sees</span>
          {items.map((item) => (
            <span key={item} className="rounded-full border px-2 py-0.5" style={{ borderColor: "var(--border-default)" }}>{item}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
