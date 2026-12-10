import { useCallback, useMemo, useState } from "react";
import { ArrowRight, ExternalLink, ListTodo, Play, Plug } from "lucide-react";
import type { Task, TaskClient } from "@matrix-os/contracts/tasks";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Status } from "../studio/primitives/Status.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SchedulePageHeader } from "../schedules/SchedulePageHeader.js";
import { SimpleLoadError } from "../simple-mode/SimpleLoadStates.js";
import { useSimpleData } from "../simple-mode/use-simple-data.js";

const AGENT_WORDS: Record<NonNullable<Task["agent"]>["status"], string> = { working: "working", "needs-you": "needs you", done: "done", failed: "failed" };
const NO_TASKS: Task[] = [];

export interface TasksPageProps {
  client: TaskClient;
  onBack: () => void;
  /** Opens the task's linked chat or terminal. */
  onOpen: (task: Task) => void;
  /** Settings → Integrations (Linear, GitHub). */
  onConnectSource: () => void;
}

/** One task: key, title, project and state, then the agent on it with Open, or Start agent. */
function TaskRow({ client, initial, onOpen }: { client: TaskClient; initial: Task; onOpen: (task: Task) => void }) {
  const [task, setTask] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const start = async () => {
    setBusy(true);
    setFailed(false);
    try {
      setTask(await client.startAgent(task.id));
    } catch (failure: unknown) {
      console.warn("[tasks] start agent failed", failure instanceof Error ? failure.name : "UnknownError");
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="tsk-row" aria-label={`${task.key} ${task.title}`}>
      <span className="tsk-key">{task.key}</span>
      <span className="tsk-text"><strong>{task.title}</strong><span>{task.project} · {task.state}</span></span>
      {failed ? <span className="tsk-error" role="alert">Couldn’t start an agent. Try again.</span> : null}
      {task.agent ? (
        <>
          <span className="tsk-agent"><Status status={task.agent.status} />{task.agent.agent} {AGENT_WORDS[task.agent.status]}</span>
          <Button tone="studio" variant="outline" size="sm" onClick={() => onOpen(task)}><ArrowRight size={14} aria-hidden /> Open</Button>
        </>
      ) : task.url ? (
        // A Linear or GitHub issue with no board task: Start agent is for board tasks only (spec 2797).
        <a className="tsk-link" href={task.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden /> View issue</a>
      ) : (
        <Button tone="studio" variant="outline" size="sm" className="tsk-start" disabled={busy} onClick={() => { void start(); }}><Play size={14} aria-hidden /> Start agent</Button>
      )}
    </li>
  );
}

/** Figma 3e.5 Tasks: assigned to you, from Linear and GitHub, with the agent on each. Hidden from the rail by default. */
export function TasksPage({ client, onBack, onOpen, onConnectSource }: TasksPageProps) {
  const sources = useSimpleData(useCallback((signal: AbortSignal) => client.sources(signal), [client]));
  const list = useSimpleData(useCallback((signal: AbortSignal) => client.list(signal), [client]));
  const [source, setSource] = useState<string>("all");
  const [query, setQuery] = useState("");
  const tasks = list.kind === "ready" ? list.data.items : NO_TASKS;
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tasks.filter((t) => (source === "all" || t.sourceId === source)
      && (!needle || `${t.key} ${t.title} ${t.project}`.toLowerCase().includes(needle)));
  }, [tasks, source, query]);

  if (list.kind === "error") return <SimpleLoadError what="Tasks" offline={list.offline} onRetry={list.reload} />;
  const connected = sources.kind === "ready" ? sources.data.items : [];
  const noSources = sources.kind === "ready" && connected.length === 0;
  const connect = <Button tone="studio" variant="outline" onClick={onConnectSource}><Plug size={14} aria-hidden /> Connect source</Button>;
  return (
    <div className="st-full-page tsk-page">
      <SchedulePageHeader title="Tasks" subtitle="assigned to you" onBack={onBack} actions={connect}>
        {noSources ? null : (
          <>
            <div className="tsk-sources" role="group" aria-label="Sources">
              {[{ id: "all", label: "All" }, ...connected].map((s) => (
                <button key={s.id} type="button" className="tsk-source" aria-pressed={source === s.id} onClick={() => setSource(s.id)}>{s.label}</button>
              ))}
            </div>
            <span className="sch-header-spacer" />
            <Input tone="studio" type="search" className="tsk-search" aria-label="Search tasks" placeholder="Search tasks" value={query} maxLength={120} onChange={(e) => setQuery(e.target.value)} />
          </>
        )}
      </SchedulePageHeader>
      {noSources ? (
        <EmptyState icon={Plug} title="Connect Linear or GitHub" description="Tasks assigned to you show up here, ready to hand to an agent." actions={connect} />
      ) : list.kind === "ready" && tasks.length === 0 ? (
        <EmptyState icon={ListTodo} title="Nothing assigned to you" description="New issues assigned to you in connected sources appear here." />
      ) : (
        <>
          <ul className="tsk-list" aria-label="Tasks" aria-busy={list.kind === "loading"}>
            {shown.map((t) => <TaskRow key={t.id} client={client} initial={t} onOpen={onOpen} />)}
          </ul>
          {list.kind === "ready" && shown.length === 0 ? <p className="sch-none">No tasks match.</p> : null}
          <p className="tsk-hint">Creates branch, terminal, and linked chat.</p>
        </>
      )}
    </div>
  );
}
