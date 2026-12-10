import { ArrowLeft, ArrowRight, ExternalLink, ListChecks, Play, Plug } from "lucide-react";
import { useLayoutEffect, useMemo, useState } from "react";
import { useClient } from "@/platform/client";
import { useWorkspace } from "@/platform/workspace";
import { fixtureActive } from "@/platform/launch";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { runCommand } from "@/shell/commands";
import { useAgentsView } from "@/features/agents/store";
import { Button, cx, EmptyState, ErrorBanner, FilterChip, Input, StatusGlyph } from "@matrix-os/studio-ui";
import { startBoardTask, tasksErrorMessage, useTasks, type TaskRow, type TaskSource } from "./data";
import { FIXTURE_SOURCES, FIXTURE_TASKS } from "./fixtures";

const AGENT_WORDS: Record<NonNullable<TaskRow["agent"]>["status"], string> = { working: "working", "needs-you": "needs you", done: "done", failed: "failed" };

/**
 * Tasks from Linear, GitHub and project boards (3e.5 `3045:9368`), on the Main computer's `tasks.*` operations.
 * Board tasks start an agent on a new branch with a linked chat; Linear and GitHub issues without a board task
 * open the issue. `?fixture=figma` shows the Figma rows (FIXTURE).
 */
export function TasksPage() {
  const client = useClient();
  useLayoutEffect(() => {
    useWorkspace.setState({ sidebarOpen: false });
  }, []);
  const fixture = fixtureActive("figma");
  const live = useTasks(!fixture);
  const sources: TaskSource[] = fixture ? FIXTURE_SOURCES : live.status === "ready" ? live.sources : [];
  const tasks: TaskRow[] = fixture ? FIXTURE_TASKS : live.status === "ready" ? live.tasks : [];
  const [source, setSource] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ctx = () => shellContext(client);
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => tasks.filter((task) => (source === "all" || task.sourceId === source) && (!q || `${task.key} ${task.title} ${task.project}`.toLowerCase().includes(q))),
    [tasks, source, q],
  );
  const connect = () => {
    const command = registry.commands.find((candidate) => candidate.id === "settings.task-sources") ?? registry.commands.find((candidate) => candidate.id === "settings.open");
    if (command) runCommand(command, ctx());
  };
  const openChat = (task: TaskRow) => {
    if (task.chatId) useWorkspace.getState().openTab({ kind: "chat", title: task.title, computer: "primary", params: { chatId: task.chatId } });
    else { useAgentsView.getState().setTab("running"); ctx().setRail("agents"); }
  };
  const start = async (task: TaskRow) => {
    if (fixture || !task.projectSlug) {
      useAgentsView.getState().openNewAgent(null, `${task.key} ${task.title}\n\nWork on this ticket in ${task.project}: create a branch, implement it with tests, and open a draft PR.`);
      return;
    }
    setStarting(task.id);
    setError(null);
    try {
      const { chatId } = await startBoardTask(task);
      if (chatId) useWorkspace.getState().openTab({ kind: "chat", title: task.title, computer: "primary", params: { chatId } });
      live.reload();
    } catch (failure: unknown) {
      setError(tasksErrorMessage(failure));
    } finally {
      setStarting(null);
    }
  };
  const loading = !fixture && live.status === "loading";
  const failed = !fixture && live.status === "error" ? live.message : null;
  const banner = error ?? failed;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="box-content flex h-7 shrink-0 items-center gap-2.5 px-7 pt-[21px] pb-[3px]">
        <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => ctx().setRail("studio")}>Back to app</Button>
        <h1 className="type-title m-0 text-text-primary">Tasks</h1>
        <span className="type-body text-text-faint">assigned to you</span>
        <span className="min-w-0 flex-1" />
        <Button variant="outline" icon={Plug} onClick={connect}>Connect source</Button>
      </header>
      <div className="flex h-[50px] shrink-0 items-start gap-2 border-b pt-[9px] border-border-default px-7">
        {sources.length ? (
          <>
            <FilterChip variant="outline" label="All" selected={source === "all"} onClick={() => setSource("all")} />
            {sources.map((entry) => <FilterChip variant="outline" key={entry.id} label={entry.label} selected={source === entry.id} onClick={() => setSource(entry.id)} />)}
          </>
        ) : null}
        <span className="min-w-0 flex-1" />
        <Input aria-label="Search tasks" placeholder="Search tasks" value={query} onChange={(event) => setQuery(event.target.value)} className="w-[220px]" />
      </div>
      {banner ? <div className="px-7 pt-3"><ErrorBanner message={banner} action={failed ? <Button size="sm" variant="outline" onClick={() => live.reload()}>Try again</Button> : undefined} /></div> : null}
      {loading ? null : tasks.length === 0 ? (
        failed ? null : (
          <div className="flex flex-1 items-center justify-center pb-16">
            {sources.length ? (
              <EmptyState icon={ListChecks} title="Nothing assigned to you" description="Open tasks from your sources show here." />
            ) : (
              <EmptyState icon={ListChecks} title="No task sources yet" description="Connect Linear or GitHub to start agents on your tickets."
                actions={<Button variant="primary" icon={Plug} onClick={connect}>Connect source</Button>} />
            )}
          </div>
        )
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-2 pb-10">
          <div role="list" aria-label="Tasks">
            {visible.map((task) => (
              <div key={task.id} role="listitem" className={cx("flex h-12 items-center gap-4 border-b border-border-default pr-4 pl-4 hover:bg-surface-hover")}>
                <span className="type-mono w-[66px] shrink-0 truncate text-text-muted" title={task.key}>{task.key}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="type-body-medium truncate text-text-primary">{task.title}</span>
                  <span className="type-small truncate text-text-muted">{task.project} · {task.state}</span>
                </span>
                {task.agent ? (
                  <span className="type-small flex items-center gap-1.5 text-text-muted">
                    <StatusGlyph status={task.agent.status} size={12} />{task.agent.agent} {AGENT_WORDS[task.agent.status]}
                  </span>
                ) : null}
                {task.agent || task.chatId ? (
                  <Button size="sm" variant="outline" icon={ArrowRight} onClick={() => openChat(task)}>Open</Button>
                ) : task.url && !task.projectSlug && !fixture ? (
                  <Button size="sm" variant="outline" icon={ExternalLink} onClick={() => window.open(task.url, "_blank", "noopener,noreferrer")}>Open issue</Button>
                ) : (
                  <Button size="sm" variant="outline" icon={Play} loading={starting === task.id} disabled={starting !== null} onClick={() => { void start(task); }}>Start agent</Button>
                )}
              </div>
            ))}
          </div>
          <p className="type-caption m-0 pt-3 pl-4 text-text-faint">Creates branch, terminal, and linked chat.</p>
        </div>
      )}
    </div>
  );
}
