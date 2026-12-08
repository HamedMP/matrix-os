import type { FirstRunStateV1 } from "@matrix-os/contracts/studio";

export type ChecklistFact = FirstRunStateV1["facts"][number];

/** `shortcut` (a binding like "Mod+T") is appended to `todo` in this platform's keys: "(⌘T)" or "(Ctrl+T)". */
export interface ChecklistItem { id: ChecklistFact; title: string; todo: string; done: string; shortcut?: string }

/** Figma 3a.9 Setup checklist `3096:51410`. Each item ticks only from an observed fact (R38). */
export const SETUP_CHECKLIST: readonly ChecklistItem[] = [
  { id: "computer-connected", title: "Computers", todo: "Connect This Mac, a server or a Matrix computer.", done: "A computer is connected." },
  { id: "terminal-opened", title: "First terminal", todo: "Open a terminal", shortcut: "Mod+T", done: "You opened a terminal." },
  { id: "agent-started", title: "Subscriptions", todo: "Start Claude, Codex or another agent with your own login.", done: "An agent ran with your login." },
  { id: "project-opened", title: "First project", todo: "Open or add a project on any computer.", done: "You opened a project." },
  { id: "signed-in", title: "Matrix account", todo: "Optional: sign in for Matrix computers and your phone.", done: "Signed in." },
];

export interface ChecklistProgress {
  items: Array<ChecklistItem & { checked: boolean }>;
  done: number;
  total: number;
  /** True only when every item was observed; zero observed facts is never "all set" (vacuous-truth rule). */
  allSet: boolean;
}

export function checklistProgress(facts: readonly string[], items: readonly ChecklistItem[] = SETUP_CHECKLIST): ChecklistProgress {
  const observed = new Set(facts);
  const rows = items.map((item) => ({ ...item, checked: observed.has(item.id) }));
  const done = rows.filter((row) => row.checked).length;
  return { items: rows, done, total: rows.length, allSet: rows.length > 0 && done === rows.length };
}
