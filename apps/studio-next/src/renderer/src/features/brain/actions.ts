import type { ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";
import { noteTitle } from "./markdown";

/** Brain tab kinds. One tab per note; one Ask and one Search tab that follow their latest input. */
export const KIND = { home: "brain.home", note: "brain.note", ask: "brain.ask", search: "brain.search" } as const;

export const noteTabId = (path: string) => `${KIND.note}:${path}`;
const primary = (ctx: ShellContext) => ctx.computers[0]?.slot ?? null;

export function openNote(ctx: ShellContext, path: string, options: { edit?: boolean } = {}): void {
  ctx.openTab({ id: noteTabId(path), kind: KIND.note, title: noteTitle(path), computer: primary(ctx), params: { path, edit: options.edit ?? false } });
}

export function openAsk(ctx: ShellContext, question = "", notePath: string | null = null): void {
  const id = ctx.openTab({ id: KIND.ask, kind: KIND.ask, title: "Ask", computer: primary(ctx), params: { question, notePath, nonce: Date.now() } });
  // An Ask tab that is already open takes the new question.
  useWorkspace.getState().updateTab(id, { params: { question, notePath, nonce: Date.now() } });
}

export function openSearch(ctx: ShellContext, query: string): void {
  const id = ctx.openTab({ id: KIND.search, kind: KIND.search, title: "Search", computer: primary(ctx), params: { query } });
  useWorkspace.getState().updateTab(id, { params: { query } });
}

/** The Brain home as its own tab ("Brain"), so it shows over whatever tab was in front. */
export function showBrainHome(ctx: ShellContext): void {
  ctx.setRail("brain");
  ctx.openTab({ id: KIND.home, kind: KIND.home, title: "Brain", computer: primary(ctx), params: {} });
}

/** Picking Brain on the rail brings a Brain tab forward unless one already is. */
export function focusOnRailEnter(ctx: ShellContext): void {
  const { tabs, activeTabId } = useWorkspace.getState();
  const active = tabs.find((tab) => tab.id === activeTabId);
  if (!active?.kind.startsWith("brain.")) showBrainHome(ctx);
}
