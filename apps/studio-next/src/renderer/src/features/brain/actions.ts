import type { ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";
import { noteTitle } from "./markdown";

/** Brain tab kinds. One tab per note; one Ask and one Search tab that follow their latest input. */
export const KIND = { note: "brain.note", ask: "brain.ask", search: "brain.search" } as const;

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

/** Back to the Brain home: it shows while no tab is active. */
export function showBrainHome(ctx: ShellContext): void {
  ctx.setRail("brain");
  useWorkspace.setState({ activeTabId: null });
}
