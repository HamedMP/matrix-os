import { FolderOpen, GitBranch, GitPullRequest, MessageSquare, Terminal } from "lucide-react";
import { useMemo, useState } from "react";
import type { ProjectTask } from "@matrix-os/contracts/project-tasks";
import { useClient } from "@/platform/client";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { AgentMark, Avatar, Button, cx, EmptyState, Icon, LetterTile, MachineChip, PageTabs, Pill, StatTile, StatusGlyph, type AgentStatus } from "@matrix-os/studio-ui";
import { ago } from "@/features/terminals/model";
import { launch } from "../LaunchPicker";
import { useProjectsStore } from "../projects";
import { openItem } from "./actions";
import type { SbItem, SbProject, SidebarData } from "./model";
import { BOARD_COLUMNS, useProjectBoard } from "./project-board";
import { ScopeList } from "./ScopeSurface";
import { SpaceSquare } from "./rows";

/**
 * A project in its own tab (Figma 14.1 Overview `3080:29128`, 14.2 Board `3080:29843`): what runs in
 * the repo on every space (agents, terminals, chats), its board, and its folder. Real data only:
 * rows from the computers, tasks from the project's board, branch from source control.
 */

type Section = "overview" | "board" | "chats" | "terminals" | "files";

const PHRASE: Record<AgentStatus, string> = { working: "is working", "needs-you": "needs you", done: "finished", failed: "failed", idle: "is idle", offline: "is offline" };

export function ProjectPage({ project, data, tabId }: { project: SbProject; data: SidebarData; tabId: string }) {
  const client = useClient();
  const [section, setSection] = useState<Section>("overview");
  const gateway = useProjectsStore((state) => {
    const at = project.id.indexOf(":");
    return (state.byComputer[project.computer] ?? []).find((candidate) => candidate.id === project.id.slice(at + 1));
  });
  const computer = data.computers.find((candidate) => candidate.slot === project.computer);
  const items = useMemo(() => data.items.filter((item) => item.project === project.id), [data.items, project.id]);
  const board = useProjectBoard(project.computer, gateway?.slug ?? null);
  const tasks = board.status === "ready" ? board.tasks : [];
  const chats = items.filter((item) => item.kind === "chat");
  const sessions = items.filter((item) => item.kind !== "chat");
  const ref = gateway ? { id: gateway.id, cwd: gateway.cwd } : null;
  const ctx = () => shellContext(client);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
      <header className="flex shrink-0 items-center gap-2.5 px-6 pt-4 pb-3">
        <LetterTile letter={project.letter} size={24} />
        <h1 className="type-title min-w-0 truncate text-text-primary">{project.name}</h1>
        {gateway?.branch ? (
          <span className="type-mono flex shrink-0 items-center gap-1 text-text-muted">
            <Icon icon={GitBranch} size={12} />{gateway.branch}{project.behind ? ` · ↓${project.behind}` : ""}{gateway.ahead ? ` ↑${gateway.ahead}` : ""}
          </span>
        ) : null}
        {computer ? <MachineChip name={computer.label} state={computer.health === "online" ? "connected" : computer.health === "offline" ? "offline" : "reconnecting"} /> : null}
        <span className="min-w-0 flex-1" />
        <Button size="sm" variant="outline" icon={MessageSquare} onClick={() => launch(client, { kind: "chat", computer: project.computer, project: ref, split: false })}>New chat</Button>
        <Button size="sm" variant="primary" icon={Terminal} onClick={() => launch(client, { kind: "terminal", computer: project.computer, project: ref, split: false })}>New terminal</Button>
      </header>
      <PageTabs<Section>
        label="Project"
        value={section}
        onChange={setSection}
        className="shrink-0 border-b border-border-default px-6"
        tabs={[
          { value: "overview", label: "Overview" },
          { value: "board", label: "Board", ...(tasks.length ? { count: tasks.filter((task) => task.status !== "done" && task.status !== "canceled").length } : {}) },
          { value: "chats", label: "Chats", ...(chats.length ? { count: chats.length } : {}) },
          { value: "terminals", label: "Terminals", ...(sessions.length ? { count: sessions.length } : {}) },
          { value: "files", label: "Files" },
        ]}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {section === "overview" ? <Overview project={project} items={items} tasks={tasks} boardKnown={Boolean(gateway)} folder={gateway?.cwd ?? null} computerLabel={computer?.label ?? project.computer} onOpen={(item) => openItem(ctx(), item)} data={data} /> : null}
        {section === "board" ? <Board state={board.status} tasks={tasks} registered={Boolean(gateway)} /> : null}
        {section === "chats" ? <ListSection data={data} items={chats} tabId={`${tabId}-chats`} empty="No chats in this repo yet." /> : null}
        {section === "terminals" ? <ListSection data={data} items={sessions} tabId={`${tabId}-terminals`} empty="Nothing runs in this repo yet." /> : null}
        {section === "files" ? <Files folder={gateway?.cwd ?? null} computer={project.computer} /> : null}
      </div>
    </div>
  );
}

function Overview({ project, items, tasks, boardKnown, folder, computerLabel, onOpen, data }: {
  project: SbProject; items: SbItem[]; tasks: ProjectTask[]; boardKnown: boolean; folder: string | null; computerLabel: string; onOpen(item: SbItem): void; data: SidebarData;
}) {
  const agents = items.filter((item) => item.kind === "agent" && (item.status === "working" || item.status === "needs-you"));
  const harnesses = Object.entries(agents.reduce<Record<string, number>>((counts, item) => ({ ...counts, [item.process || "agent"]: (counts[item.process || "agent"] ?? 0) + 1 }), {}));
  const prs = tasks.filter((task) => task.pullRequest && (task.pullRequest.state === "open" || task.pullRequest.state === "draft"));
  const review = prs.filter((task) => task.pullRequest?.review === "review_required").length;
  const open = tasks.filter((task) => task.status !== "done" && task.status !== "canceled");
  const inProgress = tasks.filter((task) => task.status === "in_progress").length;
  const spaces = new Map(data.spaces.map((space) => [space.id, space]));
  // What moves first (needs you, working, failed), then the most recently active.
  const urgency = (item: SbItem) => (item.status === "needs-you" ? 0 : item.status === "failed" ? 1 : item.status === "working" ? 2 : 3);
  const recent = [...items].sort((a, b) => urgency(a) - urgency(b) || (b.activeAt ?? 0) - (a.activeAt ?? 0)).slice(0, 8);
  return (
    <div className="flex gap-6 px-6 py-6">
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        <div className="grid grid-cols-4 gap-3">
          <StatTile className="w-auto" label="Agents running" value={String(agents.length)} sub={harnesses.map(([name, count]) => `${count} ${name}`).join(" · ") || "None right now"} />
          <StatTile className="w-auto" label="Open PRs" value={boardKnown ? String(prs.length) : "—"} sub={boardKnown ? `${review} need${review === 1 ? "s" : ""} review` : "From the project board"} />
          <StatTile className="w-auto" label="Tasks in progress" value={boardKnown ? String(inProgress) : "—"} sub={boardKnown ? `of ${open.length} open` : "Add the repo as a project"} />
          <StatTile className="w-auto" label="Terminals & chats" value={String(items.length)} sub={`${new Set(items.map((item) => item.space)).size} space${new Set(items.map((item) => item.space)).size === 1 ? "" : "s"}`} />
        </div>
        <section className="flex flex-col">
          <h2 className="type-heading pb-2 text-text-primary">Recent</h2>
          {recent.length === 0 ? <p className="type-small text-text-faint">Nothing has run in this repo yet.</p> : null}
          {recent.map((item) => {
            const space = item.space ? spaces.get(item.space) : undefined;
            return (
              <button key={item.key} type="button" onClick={() => onOpen(item)} className="flex h-[34px] items-center gap-2.5 border-b border-border-default text-left hover:bg-sidebar-hover">
                <StatusGlyph status={item.status === "idle" ? "none" : item.status} />
                <span className="type-small min-w-0 flex-1 truncate text-text-primary">
                  {item.title}{item.process ? ` · ${item.process}` : ""} <span className="text-text-muted">{PHRASE[item.status]}</span>
                </span>
                {space ? <span className="flex shrink-0 items-center gap-1"><SpaceSquare color={space.color} size={8} /><span className="type-caption text-text-faint">{space.name}</span></span> : null}
                <span className="type-caption w-10 shrink-0 text-right text-text-faint">{item.activeAt ? ago(new Date(item.activeAt).toISOString(), data.now) : ""}</span>
              </button>
            );
          })}
        </section>
      </div>
      <aside className="flex w-[320px] shrink-0 flex-col gap-5">
        <section className="flex flex-col gap-1.5">
          <h2 className="type-body-medium text-text-primary">About</h2>
          <p className="type-small text-text-muted">{folder ? `~/${folder}` : `Found in terminal folders on ${computerLabel}.`}</p>
          <p className="type-small text-text-faint">On {computerLabel}{project.behind ? ` · ${project.behind} commits behind upstream` : ""}</p>
        </section>
        <section className="flex flex-col gap-1.5">
          <h2 className="type-body-medium text-text-primary">Sources</h2>
          <p className="type-small text-text-muted">{boardKnown ? "Project board" : "None yet: add the repo as a project for a board."}</p>
        </section>
      </aside>
    </div>
  );
}

function Board({ state, tasks, registered }: { state: string; tasks: ProjectTask[]; registered: boolean }) {
  if (!registered) return <div className="p-10"><EmptyState icon={FolderOpen} title="No board for this folder" description="This repo was found in a terminal's folder. Add it as a project to give it a board." /></div>;
  if (state === "error") return <div className="p-10"><EmptyState icon={FolderOpen} title="Couldn't load the board" description="The computer didn't answer. Try again in a moment." /></div>;
  return (
    <div className="flex min-h-full gap-3 overflow-x-auto px-4 py-4">
      {BOARD_COLUMNS.map((column) => {
        const cards = tasks.filter((task) => task.status === column.status);
        return (
          <section key={column.status} aria-label={column.label} className="flex w-[260px] shrink-0 flex-col gap-2 rounded-lg bg-surface-sunken p-2.5">
            <h3 className="flex h-6 items-center gap-1.5 px-0.5">
              <span className="type-small-medium text-text-primary">{column.label}</span>
              <span className="type-caption text-text-faint">{state === "loading" ? "" : cards.length}</span>
            </h3>
            {cards.map((task) => <TaskCard key={task.id} task={task} />)}
          </section>
        );
      })}
    </div>
  );
}

const SESSION_STATUS: Record<string, AgentStatus> = { idle: "idle", working: "working", done: "done", blocked: "needs-you", error: "failed" };

function TaskCard({ task }: { task: ProjectTask }) {
  const assignee = task.assignee?.replace(/^(user|agent|system):/, "") ?? null;
  return (
    <article className="flex flex-col gap-2 rounded-md border border-border-default bg-surface-base p-3">
      <div className="flex items-center gap-2">
        <span className="type-mono min-w-0 flex-1 truncate text-text-faint">{task.key}</span>
        {assignee ? <Avatar name={assignee} size={20} /> : null}
      </div>
      <p className="type-body-medium text-text-primary">{task.title}</p>
      {task.labels.length ? <div className="flex flex-wrap gap-1">{task.labels.slice(0, 4).map((label) => <Pill key={label}>{label}</Pill>)}</div> : null}
      {task.sessions.slice(0, 2).map((session) => (
        <span key={session.ref} className="type-caption flex items-center gap-1.5 text-text-muted">
          <StatusGlyph status={SESSION_STATUS[session.agentStatus] === "idle" ? "none" : SESSION_STATUS[session.agentStatus] ?? "none"} size={12} />
          {session.harness ? <AgentMark agent={session.harness} size={14} /> : <Icon icon={Terminal} size={12} />}
          <span className="truncate">{session.title}</span>
        </span>
      ))}
      {task.pullRequest ? (
        <span className="type-caption flex items-center gap-1 text-text-muted">
          <Icon icon={GitPullRequest} size={12} />PR #{task.pullRequest.number} · {task.pullRequest.state}
        </span>
      ) : null}
    </article>
  );
}

function ListSection({ data, items, tabId, empty }: { data: SidebarData; items: SbItem[]; tabId: string; empty: string }) {
  if (!items.length) return <p className="type-small px-6 py-6 text-text-faint">{empty}</p>;
  return <div className={cx("max-w-[560px] px-4 py-3")}><ScopeList data={data} items={items} scopeKey={tabId} name="this repo" /></div>;
}

function Files({ folder, computer }: { folder: string | null; computer: string }) {
  const client = useClient();
  const files = registry.newTab.find((action) => action.id === "files.new-tab");
  return (
    <div className="flex flex-col items-start gap-3 px-6 py-6">
      <p className="type-small text-text-muted">{folder ? `~/${folder}` : "This repo's folder isn't registered yet."}</p>
      {files ? <Button size="sm" variant="outline" icon={FolderOpen} onClick={() => files.run(shellContext(client), computer)}>Open Files</Button> : null}
    </div>
  );
}
