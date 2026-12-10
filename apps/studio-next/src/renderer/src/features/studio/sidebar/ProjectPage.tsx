import { ArrowRight, FolderOpen, GitBranch, GitPullRequest, MessageSquare, Terminal } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { ProjectTask } from "@matrix-os/contracts/project-tasks";
import { useClient } from "@/platform/client";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { AgentMark, Avatar, Button, cx, EmptyState, Icon, LetterTile, MachineChip, PageTabs, Pill, StatTile, StatusGlyph, type AgentStatus } from "@matrix-os/studio-ui";
import { ago } from "@/features/terminals/model";
import { launch } from "../LaunchPicker";
import { useProjectsStore, type StudioProject } from "../projects";
import { openItem } from "./actions";
import type { SbComputer, SbItem, SbProject, SidebarData } from "./model";
import { BOARD_COLUMNS, useProjectBoard } from "./project-board";
import { ScopeList } from "./ScopeSurface";
import { computerGlyph, SpaceSquare } from "./rows";

/**
 * A project in its own tab (Figma 96.2 Overview `3597:539`, 96.3 Board `3594:277460`, 96.4 Work
 * `3598:471`; built on 14.1/14.2): what runs in the repo on every computer that has it checked out,
 * its board, and its folder. Real data only: rows from the computers, tasks from the project's
 * board, branch from source control. Docs, Tools and People wait for a project summary route
 * (studio-next-gaps.md), so their tabs and cards are left out rather than drawn empty.
 */

type Section = "overview" | "board" | "work" | "files";

const DAY_MS = 86_400_000;
const LIVE_LIMIT = 10;
const urgency = (item: SbItem) => (item.status === "needs-you" ? 0 : item.status === "failed" ? 1 : item.status === "working" ? 2 : item.status === "done" ? 3 : 4);

export function ProjectPage({ project, data, tabId }: { project: SbProject; data: SidebarData; tabId: string }) {
  const client = useClient();
  const [section, setSection] = useState<Section>("overview");
  const store = useProjectsStore((state) => state.byComputer);
  const gatewayOf = (entry: SbProject): StudioProject | undefined => {
    const at = entry.id.indexOf(":");
    return (store[entry.computer] ?? []).find((candidate) => candidate.id === entry.id.slice(at + 1));
  };
  const gateway = gatewayOf(project);
  const computer = data.computers.find((candidate) => candidate.slot === project.computer);
  // 96.2 "Checked out on": the same repo on other computers is one project.
  const checkouts = useMemo(() => {
    const same = data.projects.filter((entry) => entry.name.toLowerCase() === project.name.toLowerCase());
    return [project, ...same.filter((entry) => entry.id !== project.id)];
  }, [data.projects, project]);
  const items = useMemo(() => {
    const ids = new Set(checkouts.map((entry) => entry.id));
    return data.items.filter((item) => item.project !== null && ids.has(item.project));
  }, [data.items, checkouts]);
  const board = useProjectBoard(project.computer, gateway?.slug ?? null);
  const tasks = board.status === "ready" ? board.tasks : [];
  const ref = gateway ? { id: gateway.id, cwd: gateway.cwd } : null;
  const others = checkouts.slice(1).map((entry) => data.computers.find((candidate) => candidate.slot === entry.computer)?.label).filter(Boolean);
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
        {others.length ? <span className="type-caption min-w-0 truncate text-text-faint">+ {others.join(", ")}</span> : null}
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
          { value: "work", label: "Work", ...(items.length ? { count: items.length } : {}) },
          { value: "files", label: "Files" },
        ]}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {section === "overview" ? (
          <Overview
            items={items}
            tasks={tasks}
            boardKnown={Boolean(gateway)}
            checkouts={checkouts.map((entry) => ({ project: entry, gateway: gatewayOf(entry), computer: data.computers.find((candidate) => candidate.slot === entry.computer) }))}
            data={data}
            onOpen={(item) => openItem(ctx(), item)}
            onSection={setSection}
          />
        ) : null}
        {section === "board" ? <Board state={board.status} tasks={tasks} registered={Boolean(gateway)} /> : null}
        {section === "work" ? <ListSection data={data} items={items} tabId={`${tabId}-work`} empty="Nothing runs in this repo yet." /> : null}
        {section === "files" ? <Files folder={gateway?.cwd ?? null} computer={project.computer} /> : null}
      </div>
    </div>
  );
}

type Checkout = { project: SbProject; gateway: StudioProject | undefined; computer: SbComputer | undefined };

function Card({ title, count, action, children, className }: { title: string; count?: number | string; action?: { label: string; run(): void }; children: ReactNode; className?: string }) {
  return (
    <section className={cx("flex flex-col rounded-lg border border-border-default bg-surface-base px-4 pt-3 pb-3", className)}>
      <div className="flex h-6 items-center gap-1.5">
        <h2 className="type-body-medium text-text-primary">{title}</h2>
        {count !== undefined ? <span className="type-caption text-text-faint">{count}</span> : null}
        <span className="flex-1" />
        {action ? (
          <button type="button" onClick={action.run} className="type-caption flex items-center gap-0.5 rounded-sm px-1 text-text-muted hover:bg-sidebar-hover hover:text-text-primary">
            {action.label}<Icon icon={ArrowRight} size={11} />
          </button>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** "agent · 2 subagents", "terminal · bun", "chat": what the row is, then what hangs under it. */
function subline(item: SbItem, children: readonly SbItem[]): string {
  const parts: string[] = [item.parent ? "subagent" : item.kind];
  if (item.process && item.kind !== "chat") parts.push(item.process);
  const agents = children.filter((child) => child.kind === "agent").length;
  const terminals = children.length - agents;
  if (agents) parts.push(`${agents} subagent${agents === 1 ? "" : "s"}`);
  if (terminals) parts.push(`${terminals} terminal${terminals === 1 ? "" : "s"}`);
  if (item.metaTone === "failed" && item.meta) parts.push(item.meta);
  return parts.join(" · ");
}

function Overview({ items, tasks, boardKnown, checkouts, data, onOpen, onSection }: {
  items: SbItem[]; tasks: ProjectTask[]; boardKnown: boolean; checkouts: Checkout[]; data: SidebarData; onOpen(item: SbItem): void; onSection(section: Section): void;
}) {
  const agents = items.filter((item) => item.kind === "agent" && (item.status === "working" || item.status === "needs-you"));
  const harnesses = Object.entries(agents.reduce<Record<string, number>>((counts, item) => ({ ...counts, [item.process || "agent"]: (counts[item.process || "agent"] ?? 0) + 1 }), {}));
  const open = tasks.filter((task) => task.status !== "done" && task.status !== "canceled");
  const inProgress = tasks.filter((task) => task.status === "in_progress").length;
  const chats = items.filter((item) => item.kind === "chat");
  const chatsToday = chats.filter((item) => item.activeAt !== null && data.now - item.activeAt < DAY_MS).length;
  const spaces = new Map(data.spaces.map((space) => [space.id, space]));
  const childrenOf = new Map<string, SbItem[]>();
  for (const item of items) if (item.parent) childrenOf.set(item.parent, [...(childrenOf.get(item.parent) ?? []), item]);
  // 96.2 "Live now": what moves first, then the most recent; children stay under their agent's line.
  const live = items.filter((item) => !item.parent).sort((a, b) => urgency(a) - urgency(b) || (b.activeAt ?? 0) - (a.activeAt ?? 0)).slice(0, LIVE_LIMIT);
  const byComputer = data.computers.map((entry) => ({ computer: entry, rows: live.filter((item) => item.computer === entry.slot) })).filter((group) => group.rows.length);
  const chatsOnly = live.filter((item) => item.computer === null);
  const groups = chatsOnly.length ? [...byComputer, { computer: null, rows: chatsOnly }] : byComputer;

  return (
    <div className="flex gap-5 px-6 py-6">
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <div className="grid grid-cols-4 gap-3">
          <StatTile className="w-auto" label="Agents running" value={String(agents.length)} sub={harnesses.map(([name, count]) => `${count} ${name}`).join(" · ") || "None right now"} />
          <StatTile className="w-auto" label="Tasks in progress" value={boardKnown ? String(inProgress) : "—"} sub={boardKnown ? `of ${open.length} open` : "Add the repo as a project"} />
          <StatTile className="w-auto" label="Chats" value={String(chats.length)} sub={`${chatsToday} active today`} />
          <StatTile className="w-auto" label="Checked out on" value={String(checkouts.length)} sub={checkouts.length === 1 ? "computer" : "computers"} />
        </div>
        <Card title="Live now" count={items.filter((item) => !item.parent).length} action={{ label: "All work", run: () => onSection("work") }}>
          {groups.length === 0 ? <p className="type-small py-2 text-text-faint">Nothing runs in this repo yet.</p> : null}
          {groups.map((group) => (
            <div key={group.computer?.slot ?? "chats"} className="flex flex-col">
              <div className="flex h-7 items-end gap-1.5 pb-1">
                {group.computer ? <Icon icon={computerGlyph(group.computer.kind)} size={12} className="text-text-muted" /> : <Icon icon={MessageSquare} size={12} className="text-text-muted" />}
                <span className="type-small text-text-muted">{group.computer?.label ?? "Chats"}</span>
                <span className="type-caption text-text-faint">{group.rows.length}</span>
              </div>
              {group.rows.map((item) => {
                const space = item.space ? spaces.get(item.space) : undefined;
                return (
                  <button key={item.key} type="button" onClick={() => onOpen(item)} className="flex min-h-[43px] items-center gap-2.5 rounded-sm px-1 text-left hover:bg-sidebar-hover">
                    {item.agent && item.agent !== "shell" ? <AgentMark agent={item.agent} size={16} /> : <Icon icon={item.kind === "chat" ? MessageSquare : Terminal} size={16} className="shrink-0 text-text-muted" />}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="type-body truncate text-text-primary">{item.title}</span>
                      <span className="type-caption truncate text-text-faint">{subline(item, childrenOf.get(item.key) ?? [])}</span>
                    </span>
                    {space ? <span className="flex shrink-0 items-center gap-1"><SpaceSquare color={space.color} size={8} /><span className="type-caption text-text-faint">{space.name}</span></span> : null}
                    {item.status === "needs-you" ? <Pill tone="needs-you">Needs you</Pill> : null}
                    <span className="type-caption w-8 shrink-0 text-right text-text-faint">{item.activeAt ? ago(new Date(item.activeAt).toISOString(), data.now) : ""}</span>
                    <StatusGlyph status={item.status} size={12} />
                  </button>
                );
              })}
            </div>
          ))}
        </Card>
        {boardKnown ? (
          <Card title="Board" action={{ label: "Open board", run: () => onSection("board") }}>
            <div className="grid grid-cols-5 gap-2 pt-2">
              {BOARD_COLUMNS.map((column) => (
                <div key={column.status} className="flex flex-col gap-0.5 rounded-md bg-surface-sunken px-3 py-2">
                  <span className="type-caption text-text-muted">{column.label}</span>
                  <span className="type-heading text-text-primary">{tasks.filter((task) => task.status === column.status).length}</span>
                </div>
              ))}
            </div>
          </Card>
        ) : null}
      </div>
      <aside className="flex w-[320px] shrink-0 flex-col gap-4">
        <Card title="Checkouts" count={checkouts.length}>
          {checkouts.map(({ project, gateway, computer }) => {
            const here = items.filter((item) => item.computer === project.computer);
            const status: AgentStatus | "none" = here.some((item) => item.status === "working") ? "working" : here.length ? "idle" : "none";
            const path = gateway ? `~/${gateway.cwd}` : "found in terminal folders";
            const branch = gateway?.branch ? ` · ${gateway.branch}${project.behind ? ` ↓${project.behind}` : ""}${gateway.ahead ? ` ↑${gateway.ahead}` : ""}` : "";
            return (
              <div key={project.id} className="flex min-h-[43px] items-center gap-2.5">
                <Icon icon={computer ? computerGlyph(computer.kind) : FolderOpen} size={16} className="shrink-0 text-text-muted" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="type-body truncate text-text-primary">{computer?.label ?? project.computer}</span>
                  <span className="type-caption truncate text-text-faint">{path}{branch}</span>
                </span>
                <StatusGlyph status={status} size={12} />
              </div>
            );
          })}
        </Card>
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
