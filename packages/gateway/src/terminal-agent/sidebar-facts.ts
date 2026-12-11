import type { TerminalRef, TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import { identifyAgent, type TerminalSidebarFacts } from "@matrix-os/contracts/terminal-agent-status";
import { boundedOperation } from "../bounded-operation.js";
import type { AgentFactsRead } from "./status-source.js";

export type NativeSidebarTopicReader = (ref: TerminalRef & { incarnation: string }) => Promise<string | null>;

/** Match the admission's bounded number of managed native sources. */
const MAX_NATIVE_TOPICS = 32;

export async function nativeSidebarTopics(
  workspaces: readonly TerminalWorkspace[],
  read: NativeSidebarTopicReader | undefined,
): Promise<ReadonlyMap<string, string>> {
  const topics = new Map<string, string>();
  if (!read) return topics;
  const refs = workspaces.flatMap(workspace => workspace.tabs.flatMap(tab =>
    tab.incarnation && tab.nativeHost && tab.accessScope === "owner" && (tab.status === "running" || tab.status === "idle")
      ? [{ workspaceId: workspace.id, tabId: tab.id, incarnation: tab.incarnation }] : [],
  )).slice(0, MAX_NATIVE_TOPICS);
  await Promise.all(refs.map(async ref => {
    try {
      const topic = await boundedOperation(() => read(ref), 1500);
      if (topic) topics.set(`${ref.workspaceId}:${ref.tabId}`, topic);
    } catch (error) {
      console.warn("[gateway] terminal topic unavailable", error instanceof Error ? error.name : "unknown_error");
    }
  }));
  return topics;
}

export function terminalSidebarFacts(
  workspace: TerminalWorkspace,
  tab: TerminalTab,
  read: AgentFactsRead,
  liveIncarnations: ReadonlyMap<string, string>,
  nativeTopic?: string,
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
  const topic = nativeTopic ?? (report?.title && identifyAgent(report.app) ? report.title.slice(0, 120) : undefined);
  return {
    incarnation,
    ...(binding?.paneId ? { paneId: binding.paneId } : {}),
    workspaceTab: { workspaceId: workspace.id, tabId: nativeTab?.id ?? tab.id,
      ...(workspaceName ? { workspaceName } : {}), ...(tabName ? { tabName: tabName.slice(0, 120) } : {}) },
    ...(foreground ? { foreground: { name: foreground.name, ...(foreground.agent ? { agent: foreground.agent } : {}) } } : {}),
    ...(topic ? { agentSessionTitle: topic } : {}),
    ...(parent && parent.key !== key && liveIncarnations.get(parent.key) === parent.incarnation ? { parent } : {}),
  };
}
