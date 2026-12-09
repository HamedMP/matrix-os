import { useMemo, useSyncExternalStore } from "react";
import { GitBranch } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID, studioComputerKind, type StudioComputerId } from "@matrix-os/contracts/studio";
import {
  registerRightPanelTab, registerStudioCommand, registerTabSurface, rightPanelTabs, studioCommands, tabSurfaces,
  type RightPanelContext, type TabSurfaceProps,
} from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { getActiveContext } from "../studio/registry/top-bar-slots.js";
import type { SourceControlPort } from "./source-control-port.js";
import { SourceControlChangesPanel } from "./SourceControlChangesPanel.js";
import { SourceControlView } from "./SourceControlView.js";
import type { AgentsInboxStore } from "../agents/inbox-store.js";
import type { SourceControlReview } from "./use-review-batch.js";
import { changesCountKey, publishChangesCount, useChangesCount } from "./changes-count.js";

export const SOURCE_CONTROL_FLAG = "studio_v2_chat";
export const SOURCE_CONTROL_TAB_PATH = "__source-control__";
export const SOURCE_CONTROL_RIGHT_PANEL_ID = "changes";

export interface SourceControlScope { computerId: string; projectPath: string | null }
export type CreateSourceControlPort = (scope: SourceControlScope) => SourceControlPort;

/** 3h.4: the host's Agents inbox, for diff-line review comments batched to the computer's live agents. */
export interface SourceControlReviewDeps { store(): AgentsInboxStore }

const NO_COMPUTERS: ReturnType<AgentsInboxStore["getSnapshot"]> = [];

/** The computer's agents client and its live agents, or undefined when the host has no Agents inbox for it. */
function useSourceControlReview(deps: SourceControlReviewDeps | undefined, computerId: string): SourceControlReview | undefined {
  const store = deps?.store() ?? null;
  const computers = useSyncExternalStore(
    store ? store.subscribe : () => () => {},
    store ? store.getSnapshot : () => NO_COMPUTERS,
    () => NO_COMPUTERS,
  );
  return useMemo(() => {
    // The inbox keys a Matrix computer by its slot; Studio names it `computer:<slot>` (as Tests & CI maps it).
    const inboxId = studioComputerKind(computerId) === "matrix" ? computerId.slice("computer:".length) : computerId;
    const client = store?.clientFor(inboxId) ?? null;
    if (!client) return undefined;
    const nodes = Object.values(computers.find((computer) => computer.computerId === inboxId)?.nodes ?? {});
    const agents = nodes.filter((node) => node.state === "live").map((node) => ({ nodeId: node.id, name: node.name, harness: node.harness }));
    return { client, agents };
  }, [computerId, computers, store]);
}

/**
 * WS-5 Studio registrations shared by Web and Electron (program D22): the right-panel Changes tab (83.7), the
 * Source control tab (3h.1) and ⌘K "Source control", all behind studio_v2_chat. Each host passes its own port
 * factory. Idempotent.
 */
export function registerSourceControlStudio(host: StudioHost, createPort: CreateSourceControlPort, review?: SourceControlReviewDeps): void {
  function ChangesRightPanel({ context }: { context: RightPanelContext }) {
    const { computerId, projectPath } = context;
    const port = useMemo(() => createPort({ computerId, projectPath }), [computerId, projectPath]);
    const key = changesCountKey(computerId, projectPath);
    return <SourceControlChangesPanel key={`${computerId}:${projectPath ?? ""}`} port={port} onCount={(count) => publishChangesCount(key, count)} />;
  }
  function SourceControlTab({ tabRef }: TabSurfaceProps) {
    const computerId = tabRef.computerId;
    const port = useMemo(() => createPort({ computerId, projectPath: null }), [computerId]);
    const openFile = host.openFile ? (path: string) => host.openFile?.(computerId, path) : undefined;
    const reviewFor = useSourceControlReview(review, computerId);
    return <div className="st-sc-tab"><SourceControlView key={computerId} port={port} onOpenFile={openFile} review={reviewFor} /></div>;
  }
  if (!rightPanelTabs.get(SOURCE_CONTROL_RIGHT_PANEL_ID)) {
    registerRightPanelTab({
      id: SOURCE_CONTROL_RIGHT_PANEL_ID, label: "Changes", icon: GitBranch, order: 20, flag: SOURCE_CONTROL_FLAG, component: ChangesRightPanel,
      // Figma 83.7 "Changes 3": asked once per computer and project until the panel opens and keeps it current.
      useCount: ({ computerId, projectPath }) => useChangesCount(changesCountKey(computerId, projectPath),
        () => createPort({ computerId, projectPath }).getStatus().then((status) => status.files.length)),
    });
  }
  if (!tabSurfaces.get(`builtin:${SOURCE_CONTROL_TAB_PATH}`)) {
    registerTabSurface({ id: `builtin:${SOURCE_CONTROL_TAB_PATH}`, kind: "builtin", path: SOURCE_CONTROL_TAB_PATH, title: "Source control", icon: GitBranch, flag: SOURCE_CONTROL_FLAG, component: SourceControlTab });
  }
  if (!studioCommands.get("source-control.open")) {
    registerStudioCommand({
      id: "source-control.open", title: "Source control", group: "Navigate", icon: GitBranch, flag: SOURCE_CONTROL_FLAG,
      keywords: ["changes", "diff", "commit", "git", "branch", "pull request"],
      // The focused computer's changes; This Mac only when nothing is focused (Web cannot reach This Mac).
      run: () => host.openTab({
        kind: "builtin",
        computerId: (getActiveContext().computerId ?? STUDIO_LOCAL_COMPUTER_ID) as StudioComputerId,
        path: SOURCE_CONTROL_TAB_PATH,
      }, { title: "Source control" }),
    });
  }
}
