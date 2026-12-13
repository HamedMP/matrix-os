import type { SidebarSources } from "./sidebar-model.js";

/**
 * The terminals sharing one adopted Herdr tab with this one (same Herdr session and tab), in source order and
 * including itself. A terminal outside a Herdr tab, or alone in it, returns just its own id.
 */
export function herdrTabTerminalIds(sources: Pick<SidebarSources, "computers">, computerId: string, terminalId: string): string[] {
  const terminals = sources.computers.find((computer) => computer.id === computerId)?.terminals ?? [];
  const own = terminals.find((terminal) => terminal.id === terminalId);
  if (!own?.herdrSession || !own.herdrTabId) return [terminalId];
  return terminals
    .filter((terminal) => terminal.herdrSession === own.herdrSession && terminal.herdrTabId === own.herdrTabId)
    .map((terminal) => terminal.id);
}
