import type { TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import { identifyAgent, type TerminalSidebarFacts } from "@matrix-os/contracts/terminal-agent-status";
import type { AgentFactsRead } from "./status-source.js";

export function terminalSidebarFacts(
  workspace: TerminalWorkspace,
  tab: TerminalTab,
  read: AgentFactsRead,
  liveIncarnations: ReadonlyMap<string, string>,
): TerminalSidebarFacts | undefined {
  const incarnation = tab.incarnation;
  if (!incarnation) return undefined;
  const key = `${workspace.id}:${tab.id}`;
  const observation = read.fresh ? read.sidebarBindings?.get(key) : undefined;
  const binding = observation?.incarnation === incarnation && liveIncarnations.has(key) ? observation : undefined;
  const facts = binding ? read.entries.get(key) : undefined;
  const foreground = facts?.foreground;
  const report = facts?.report;
  const parent = binding?.parent;
  // An imported record's legacy name may have originally been an OSC prompt.
  const nativeTab = workspace.scope === "herdr" ? tab.herdrTab : undefined;
  const tabName = workspace.scope === "herdr"
    ? binding?.tab && binding.tab.id === nativeTab?.id ? binding.tab.name : nativeTab?.name
    : tab.name;
  const space = workspace.scope === "herdr" ? workspace.herdrSpace : undefined;
  const workspaceName = binding?.space && binding.space.id === space?.id ? binding.space.name : space?.name;
  return {
    incarnation,
    ...(binding?.paneId ? { paneId: binding.paneId } : {}),
    workspaceTab: { workspaceId: workspace.id, tabId: nativeTab?.id ?? tab.id,
      ...(workspaceName ? { workspaceName } : {}), ...(tabName ? { tabName: tabName.slice(0, 120) } : {}) },
    ...(foreground ? { foreground: { name: foreground.name, ...(foreground.agent ? { agent: foreground.agent } : {}) } } : {}),
    ...(report?.title && identifyAgent(report.app) ? { agentSessionTitle: report.title.slice(0, 120) } : {}),
    ...(parent && parent.key !== key && liveIncarnations.get(parent.key) === parent.incarnation ? { parent } : {}),
  };
}
