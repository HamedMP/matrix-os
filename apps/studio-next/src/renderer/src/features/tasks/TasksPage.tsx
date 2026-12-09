import { ArrowLeft, ArrowRight, ListChecks, Play, Plug } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { useWorkspace } from "@/platform/workspace";
import { fixtureActive } from "@/platform/launch";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { runCommand } from "@/shell/commands";
import { useAgentsView } from "@/features/agents/store";
import { Button, cx, EmptyState, FilterChip, Input, StatusGlyph } from "@matrix-os/studio-ui";
import { FIXTURE_TASKS, type TaskItem } from "./fixtures";

type Source = "all" | "linear" | "github";

/**
 * Tasks from Linear and GitHub (3e.5 `3045:9368`). No computer serves assigned tasks yet, so live data
 * shows the connect state; `?fixture=figma` shows the Figma rows (FIXTURE). Start agent is real: it opens
 * New agent with the task as the brief.
 */
export function TasksPage() {
  const client = useClient();
  useLayoutEffect(() => {
    useWorkspace.setState({ sidebarOpen: false });
  }, []);
  const tasks: TaskItem[] = fixtureActive("figma") ? FIXTURE_TASKS : [];
  const [source, setSource] = useState<Source>("all");
  const [query, setQuery] = useState("");
  const ctx = () => shellContext(client);
  const q = query.trim().toLowerCase();
  const visible = tasks.filter((task) => (source === "all" || task.source === source) && (!q || `${task.ref} ${task.title} ${task.project}`.toLowerCase().includes(q)));
  const connect = () => {
    const command = registry.commands.find((candidate) => candidate.id === "settings.task-sources") ?? registry.commands.find((candidate) => candidate.id === "settings.open");
    if (command) runCommand(command, ctx());
  };
  const start = (task: TaskItem) => useAgentsView.getState().openNewAgent(null, `${task.ref} ${task.title}\n\nWork on this ticket in ${task.project}: create a branch, implement it with tests, and open a draft PR.`);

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
        {tasks.length ? (
          <>
            <FilterChip label="All" selected={source === "all"} onClick={() => setSource("all")} />
            <FilterChip label="Linear · ENG" selected={source === "linear"} onClick={() => setSource("linear")} />
            <FilterChip label="GitHub · matrix-os" selected={source === "github"} onClick={() => setSource("github")} />
          </>
        ) : null}
        <span className="min-w-0 flex-1" />
        <Input aria-label="Search tasks" placeholder="Search tasks" value={query} onChange={(event) => setQuery(event.target.value)} className="w-[220px]" />
      </div>
      {tasks.length === 0 ? (
        <div className="flex flex-1 items-center justify-center pb-16">
          <EmptyState icon={ListChecks} title="No task sources yet" description="Connect Linear or GitHub to start agents on your tickets."
            actions={<Button variant="primary" icon={Plug} onClick={connect}>Connect source</Button>} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-10">
          <div role="list" aria-label="Tasks">
            {visible.map((task) => (
              <div key={task.id} role="listitem" className={cx("flex h-12 items-center gap-4 border-b border-border-default pr-4 pl-4 hover:bg-surface-hover")}>
                <span className="type-mono w-16 shrink-0 text-text-muted">{task.ref}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="type-body-medium truncate text-text-primary">{task.title}</span>
                  <span className="type-small truncate text-text-muted">{task.project} · {task.state}</span>
                </span>
                {task.agent ? (
                  <>
                    <span className="type-small flex items-center gap-1.5 text-text-muted">
                      <StatusGlyph status={task.agent.status} size={12} />{task.agent.harness} {task.agent.status === "working" ? "working" : "needs you"}
                    </span>
                    <Button size="sm" variant="outline" icon={ArrowRight} onClick={() => { useAgentsView.getState().setTab("running"); ctx().setRail("agents"); }}>Open</Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" icon={Play} onClick={() => start(task)}>Start agent</Button>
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
