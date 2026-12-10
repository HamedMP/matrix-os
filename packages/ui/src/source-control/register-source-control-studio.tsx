import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { FileText, GitBranch } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID, studioComputerKind, studioRefComputerId, type StudioComputerId } from "@matrix-os/contracts/studio";
import {
  registerRightPanelTab, registerStudioCommand, registerTabSurface, rightPanelTabs, studioCommands, tabSurfaces,
  type RightPanelContext, type TabSurfaceProps,
} from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { getActiveContext } from "../studio/registry/top-bar-slots.js";
import type { SourceControlPort } from "./source-control-port.js";
import { SourceControlChangesPanel } from "./SourceControlChangesPanel.js";
import { SourceControlView } from "./SourceControlView.js";
import { SourceControlSidebar } from "./SourceControlSidebar.js";
import { publishSourceControlSidebar, useSourceControlSidebar, type SourceControlSidebarState } from "./source-control-session.js";
import type { AgentsInboxStore } from "../agents/inbox-store.js";
import type { SourceControlReview } from "./use-review-batch.js";
import { changesCountKey, publishChangesCount, useChangesCount } from "./changes-count.js";
import { setStudioPrFactsLoader, type StudioPrFactsLoader } from "./pr-facts.js";

export const SOURCE_CONTROL_FLAG = "studio_v2_chat";
export const SOURCE_CONTROL_TAB_PATH = "__source-control__";
/** A "<file> (diff)" tab (Figma 3h.1): the same page, opened on one file, with the file icon. */
export const SOURCE_DIFF_TAB_PATH = "__source-diff__";
export const SOURCE_CONTROL_RIGHT_PANEL_ID = "changes";

export interface SourceControlScope { computerId: string; projectPath: string | null }
/** The project's real port, or null when there is no project or the host cannot reach that computer's git. */
export type CreateSourceControlPort = (scope: SourceControlScope) => SourceControlPort | null;

/** A project the Source control tab can open (its folder is the port's `projectPath`). */
export interface SourceControlProject { name: string; path: string }
export interface SourceControlHostOptions {
  /** The computer's projects, for the tab when no project was focused yet. */
  listProjects?(computerId: string): Promise<SourceControlProject[]>;
  /** The Review shelf's `pr` fact (useStudioPrFacts): the computer's gateway route, or null where it has none. */
  loadPrFacts?: StudioPrFactsLoader;
}

const MAX_REMEMBERED = 32;
/** The project Changes last showed per computer: the Source control tab (which names only a computer) opens on it. */
const lastProject = new Map<string, string>();
function rememberProject(computerId: string, path: string): void {
  lastProject.delete(computerId);
  lastProject.set(computerId, path);
  while (lastProject.size > MAX_REMEMBERED) {
    const oldest = lastProject.keys().next().value;
    if (oldest === undefined) break;
    lastProject.delete(oldest);
  }
}

/**
 * A "<file> (diff)" tab names its project and file by a short id (tab refs take no paths). The ids live here,
 * bounded; after a reload the tab opens on the project Changes last showed, with no file picked.
 */
const MAX_DIFF_TARGETS = 64;
const diffTargets = new Map<string, { projectPath: string; path: string; projectSlug: string | null }>();

function hash32(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function rememberDiffTarget(projectPath: string, path: string, projectSlug: string | null): string {
  const key = `${projectPath}\n${path}`;
  const instance = `diff-${hash32(key, 0x811c9dc5)}-${hash32(key, 0x050c5d1f)}`;
  diffTargets.delete(instance);
  diffTargets.set(instance, { projectPath, path, projectSlug });
  while (diffTargets.size > MAX_DIFF_TARGETS) {
    const oldest = diffTargets.keys().next().value;
    if (oldest === undefined) break;
    diffTargets.delete(oldest);
  }
  return instance;
}

/** Tests only. */
export function forgetSourceControlProjectsForTests(): void {
  lastProject.clear();
  diffTargets.clear();
}

function SourceControlNotice({ text }: { text: string }) {
  return <p role="status" className="st-sc-notice">{text}</p>;
}

function ProjectChooser({ computerId, list, onChoose }: { computerId: string; list: SourceControlHostOptions["listProjects"]; onChoose(path: string): void }) {
  const [projects, setProjects] = useState<SourceControlProject[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!list) return;
    let alive = true;
    list(computerId).then((found) => { if (alive) setProjects(found.slice(0, 200)); }, (error: unknown) => {
      console.warn("[source-control] projects unavailable", error instanceof Error ? error.name : typeof error);
      if (alive) setFailed(true);
    });
    return () => { alive = false; };
  }, [computerId, list]);
  if (!list) return <SourceControlNotice text="Open a project to see its changes." />;
  if (failed) return <SourceControlNotice text="Couldn't load this computer's projects." />;
  if (!projects) return <SourceControlNotice text="Loading projects…" />;
  if (projects.length === 0) return <SourceControlNotice text="No projects on this computer yet." />;
  return (
    <div className="st-sc-choose">
      <p className="st-sc-notice">Choose a project to see its changes.</p>
      <ul className="st-sc-choose-list">
        {projects.map((project) => (
          <li key={project.path}><button type="button" className="st-sc-choose-item" onClick={() => onChoose(project.path)}>{project.name}</button></li>
        ))}
      </ul>
    </div>
  );
}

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
export function registerSourceControlStudio(host: StudioHost, createPort: CreateSourceControlPort, review?: SourceControlReviewDeps, options: SourceControlHostOptions = {}): void {
  if (options.loadPrFacts) setStudioPrFactsLoader(options.loadPrFacts);
  function ChangesRightPanel({ context }: { context: RightPanelContext }) {
    const { computerId, projectPath } = context;
    const port = useMemo(() => createPort({ computerId, projectPath }), [computerId, projectPath]);
    useEffect(() => { if (port && projectPath) rememberProject(computerId, projectPath); }, [computerId, port, projectPath]);
    // Figma 3h.1: while a diff tab is the active page, this tab is that page's sidebar.
    const session = useSourceControlSidebar(computerId);
    if (session) {
      return <div className="st-sc-panel-sidebar"><SourceControlSidebar view={session.view} port={session.port} activePath={session.activePath} onSelect={session.onSelect} /></div>;
    }
    if (!port) return <SourceControlNotice text={projectPath ? "Source control isn't available on this computer." : "Open a project to see its changes."} />;
    const key = changesCountKey(computerId, projectPath);
    const openDiff = (path: string) => {
      if (!projectPath) return;
      const instance = rememberDiffTarget(projectPath, path, context.project?.slug ?? null);
      const name = path.split("/").filter(Boolean).at(-1) ?? path;
      host.openTab({ kind: "builtin", computerId: computerId as StudioComputerId, path: SOURCE_DIFF_TAB_PATH, instance }, { title: `${name.slice(0, 80)} (diff)` });
    };
    return <SourceControlChangesPanel key={`${computerId}:${projectPath ?? ""}`} port={port} onCount={(count) => publishChangesCount(key, count)} onOpenDiff={openDiff} />;
  }
  function SourceControlTab({ tabRef, tabId, active }: TabSurfaceProps) {
    // A built-in surface never gets a shared ref; "" matches no computer, so it would get no port.
    const computerId = studioRefComputerId(tabRef) ?? "";
    const target = tabRef.kind === "builtin" && tabRef.instance ? diffTargets.get(tabRef.instance) : undefined;
    const [chosenProject, setProjectPath] = useState<string | null>(() => lastProject.get(computerId) ?? null);
    // A diff tab names its project; Web reuses one window for every diff, so the newest target wins.
    const projectPath = target?.projectPath ?? chosenProject;
    // Only the active page lends the right panel its sidebar (an inactive tab withdraws it).
    const owner = tabId ?? `source-control:${computerId}:${tabRef.kind === "builtin" ? tabRef.instance ?? "" : ""}`;
    const showing = active !== false;
    const onSidebar = useCallback((sidebar: SourceControlSidebarState | null) => {
      publishSourceControlSidebar(owner, sidebar && showing ? { ...sidebar, computerId } : null);
    }, [computerId, owner, showing]);
    // A real host returns no port without a project; a host that needs none (the gallery's fixture) still renders.
    const port = useMemo(() => createPort({ computerId, projectPath }), [computerId, projectPath]);
    const openFile = host.openFile ? (path: string) => host.openFile?.(computerId, path) : undefined;
    const reviewFor = useSourceControlReview(review, computerId);
    if (!port) return <div className="st-sc-tab"><ProjectChooser computerId={computerId} list={options.listProjects} onChoose={setProjectPath} /></div>;
    return (
      <div className="st-sc-tab">
        <SourceControlView key={`${computerId}:${projectPath}`} port={port} onOpenFile={openFile} review={reviewFor}
          initialPath={target && target.projectPath === projectPath ? target.path : null} onSidebar={onSidebar} />
      </div>
    );
  }
  if (!rightPanelTabs.get(SOURCE_CONTROL_RIGHT_PANEL_ID)) {
    registerRightPanelTab({
      id: SOURCE_CONTROL_RIGHT_PANEL_ID, label: "Changes", icon: GitBranch, order: 20, flag: SOURCE_CONTROL_FLAG, component: ChangesRightPanel,
      // Figma 83.7 "Changes 3": asked once per computer and project until the panel opens and keeps it current.
      useCount: ({ computerId, projectPath }) => {
        const port = createPort({ computerId, projectPath });
        return useChangesCount(changesCountKey(computerId, projectPath), port ? () => port.getStatus().then((status) => status.files.length) : null);
      },
    });
  }
  if (!tabSurfaces.get(`builtin:${SOURCE_CONTROL_TAB_PATH}`)) {
    registerTabSurface({ id: `builtin:${SOURCE_CONTROL_TAB_PATH}`, kind: "builtin", path: SOURCE_CONTROL_TAB_PATH, title: "Source control", icon: GitBranch, flag: SOURCE_CONTROL_FLAG, component: SourceControlTab });
  }
  if (!tabSurfaces.get(`builtin:${SOURCE_DIFF_TAB_PATH}`)) {
    registerTabSurface({
      id: `builtin:${SOURCE_DIFF_TAB_PATH}`, kind: "builtin", path: SOURCE_DIFF_TAB_PATH, title: "Diff", icon: FileText, flag: SOURCE_CONTROL_FLAG, component: SourceControlTab,
      // The panel's Files and Search keep the project the diff was opened from (WS-3 projectFor); unknown after a reload.
      projectFor: (ref) => (ref.kind === "builtin" && ref.instance ? diffTargets.get(ref.instance)?.projectSlug ?? null : null),
    });
  }
  if (!studioCommands.get("source-control.open")) {
    registerStudioCommand({
      id: "source-control.open", title: "Source control", group: "Navigate", icon: GitBranch, flag: SOURCE_CONTROL_FLAG,
      keywords: ["changes", "diff", "commit", "git", "branch", "pull request"],
      // The focused computer's changes; This computer only when nothing is focused (Web cannot reach This computer).
      // The commit box is the right panel's Source control tab while this page is active (3h.1), so open it too.
      run: () => {
        host.openTab({
          kind: "builtin",
          computerId: (getActiveContext().computerId ?? STUDIO_LOCAL_COMPUTER_ID) as StudioComputerId,
          path: SOURCE_CONTROL_TAB_PATH,
        }, { title: "Source control" });
        host.openRightPanel?.(SOURCE_CONTROL_RIGHT_PANEL_ID);
      },
    });
  }
}
