/**
 * "Next item that needs you" (Hamed 14:3x UX research; Figma 3b.12 Attention group, ⌘⇧A). WS-3 registers the
 * `studio.next-needing-you` command in both hosts; it runs this over the host's sidebar rows and opens the result
 * through the host's own row opener. Failed items fold into Needs you. Inert rows (nothing to open) are skipped.
 * Sidebar order, wrapping; from nothing selected, the first waiting item.
 */
export interface NeedingYouRow {
  type: string;
  key: string;
  session?: { status: string };
  chat?: { status: string };
  /** An agent row stands for its terminal: the host may report the terminal's key as current. */
  terminalKey?: string;
  inert?: boolean;
  failed?: boolean;
}

function needsYou(row: NeedingYouRow): boolean {
  if (row.inert) return false;
  const status = row.type === "session" ? row.session?.status : row.type === "chat" ? row.chat?.status : undefined;
  if (status === undefined) return false;
  return status === "needs-you" || status === "failed" || row.failed === true;
}

export function nextNeedingYou<Row extends NeedingYouRow>(rows: readonly Row[], currentKey: string | null): Row | null {
  const at = currentKey ? rows.findIndex((row) => row.key === currentKey || row.terminalKey === currentKey) : -1;
  for (let step = 1; step <= rows.length; step += 1) {
    const row = rows[(at + step + rows.length) % rows.length]!;
    if (needsYou(row)) return row;
  }
  return null;
}
