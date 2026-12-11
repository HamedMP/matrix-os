import type { TerminalRef, TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import { identifyAgent, terminalCurrentAction, type TerminalSidebarFacts } from "@matrix-os/contracts/terminal-agent-status";
import { boundedOperation } from "../bounded-operation.js";
import type { AgentFactsRead } from "./status-source.js";

export type NativeSidebarTopicRef = TerminalRef & { incarnation: string };
export type NativeSidebarTopicReader = (ref: NativeSidebarTopicRef) => Promise<string | null>;

/** Match the admission's bounded number of managed native sources. */
const MAX_NATIVE_TOPICS = 32;
const TOPIC_REFRESH_MS = 2_000;
const TOPIC_MAX_AGE_MS = 4_000;
const topicKey = (ref: NativeSidebarTopicRef) => `${ref.workspaceId}:${ref.tabId}:${ref.incarnation}`;

/** A private advisory refresh never holds the terminal event poll. */
export function createNativeSidebarTopicCache(options: {
  candidates?: () => readonly NativeSidebarTopicRef[];
  read?: NativeSidebarTopicReader;
  now: () => number;
}) {
  let latest = new Map<string, string>();
  let refreshedAt = 0;
  let nextRefreshAt = 0;
  let refreshing = false;
  let enabled = false;

  function clear() {
    enabled = false;
    latest.clear();
    nextRefreshAt = 0;
  }

  function lookup(workspaces: readonly TerminalWorkspace[], includeSidebar: boolean): ReadonlyMap<string, string> {
    const topics = new Map<string, string>();
    const { candidates, read, now } = options;
    if (!includeSidebar || !candidates || !read) { clear(); return topics; }
    enabled = true;
    const proven = new Set(candidates().slice(0, MAX_NATIVE_TOPICS).map(topicKey));
    if (proven.size === 0) { clear(); return topics; }
    const current: NativeSidebarTopicRef[] = [];
    for (const workspace of workspaces) {
      for (const tab of workspace.tabs) {
        if (!tab.incarnation || !tab.nativeHost || tab.accessScope !== "owner" || (tab.status !== "running" && tab.status !== "idle")) continue;
        const ref = { workspaceId: workspace.id, tabId: tab.id, incarnation: tab.incarnation };
        const key = topicKey(ref);
        if (!proven.delete(key)) continue;
        current.push(ref);
        const topic = latest.get(key);
        if (topic && now() - refreshedAt <= TOPIC_MAX_AGE_MS) topics.set(`${workspace.id}:${tab.id}`, topic);
      }
    }
    if (!refreshing && current.length && now() >= nextRefreshAt) {
      refreshing = true;
      nextRefreshAt = now() + TOPIC_REFRESH_MS;
      void Promise.all(current.map(async ref => {
        try {
          const topic = await boundedOperation(() => read(ref), 1500);
          return topic ? [topicKey(ref), topic] as const : null;
        } catch (error) {
          console.warn("[gateway] terminal topic unavailable", error instanceof Error ? error.name : "unknown_error");
          return null;
        }
      })).then(values => {
        if (!enabled) return;
        latest = new Map(values.filter(entry => entry !== null));
        refreshedAt = now();
      }).finally(() => { refreshing = false; });
    }
    return topics;
  }
  return { lookup, clear };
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
  const currentAction = binding?.paneId && tab.accessScope === "owner" ? terminalCurrentAction(report, foreground?.agent) : undefined;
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
    ...(currentAction ? { currentAction } : {}),
    ...(parent && parent.key !== key && liveIncarnations.get(parent.key) === parent.incarnation ? { parent } : {}),
  };
}
