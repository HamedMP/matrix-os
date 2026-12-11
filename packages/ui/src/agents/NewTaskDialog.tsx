import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, Folder, HardDrive, X } from "lucide-react";
import { SpawnRequestSchema, type AgentNode, type SpawnHarness } from "@matrix-os/contracts/agents-orchestration";
import { Dialog } from "../Dialog.js";
import { Button } from "../Button.js";
import { Menu } from "../studio/shell/Menu.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";
import { formatShortcut, type AgentMarkKind } from "../studio/primitives/primitive-model.js";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import type { FolderAgentTaskTarget } from "./folder-agent-task.js";
import { randomRequestId } from "./request-id.js";
import "./agents-page.css";

/** The agents Figma 5.3 offers, in its order; `agy` is Antigravity's harness id. */
const TASK_AGENTS: ReadonlyArray<{ id: SpawnHarness; label: string; mark: AgentMarkKind }> = [
  { id: "claude", label: "Claude", mark: "claude" }, { id: "codex", label: "Codex", mark: "codex" },
  { id: "agy", label: "Antigravity", mark: "antigravity" }, { id: "opencode", label: "OpenCode", mark: "opencode" },
  { id: "pi", label: "Pi", mark: "pi" }, { id: "hermes", label: "Hermes", mark: "hermes" },
];

const ERROR_COPY: Record<string, string> = {
  rate_limited: "Too many tasks started right now · try again in a moment",
  unavailable: "Starting agents is unavailable on this computer",
  invalid_request: "Check the task and project",
};

const RADIO_STEP: Readonly<Record<string, number | undefined>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export interface NewTaskComputer { computerId: string; name: string; client: AgentsClient | null; running: number | null; /** "Connected · 18 ms" (Figma 5.3). */ connection?: string }

/** A short agent name from the task: its first words, lowercased, joined by dashes ("dark-mode-toggle"). */
export function taskName(task: string): string {
  const words = task.toLowerCase().replace(/[^a-z0-9\s-]+/g, " ").split(/\s+/).filter((word) => word.length > 1 && !STOP_WORDS.has(word));
  return words.slice(0, 4).join("-").slice(0, 40).replace(/-+$/, "") || "task";
}
const STOP_WORDS = new Set(["a", "an", "the", "to", "of", "and", "or", "in", "on", "for", "with", "it", "is", "be", "must", "add"]);

/**
 * Figma 5.3 New task (`3062:19509`): describe the task, pick the project, computer and agent, start it.
 * Only what the spawn contract carries is shown; worktree, account and port options arrive with their layers.
 */
export function NewTaskDialog({ open, onClose, computers, initialComputerId, folderTarget, scopeSignal, loadProjects, onStarted }: {
  open: boolean;
  onClose(): void;
  computers: readonly NewTaskComputer[];
  initialComputerId: string | null;
  folderTarget?: FolderAgentTaskTarget;
  scopeSignal?: AbortSignal;
  /** The computer's project ids (from its terminal workspaces); empty when it has none. */
  loadProjects(computerId: string, signal: AbortSignal): Promise<readonly string[]>;
  onStarted(node: AgentNode, computerId: string): void;
}) {
  const launchable = computers.filter((computer) => computer.client);
  const openingComputerId = initialComputerId ?? launchable[0]?.computerId ?? null;
  const [task, setTask] = useState("");
  const [computerId, setComputerId] = useState(openingComputerId);
  const [wasOpen, setWasOpen] = useState(open);
  const [projectList, setProjectList] = useState<{ computerId: string; ids: string[]; selected: string | null; failed: boolean } | null>(null);
  const [projectLabels, setProjectLabels] = useState<{ computerId: string; client: AgentsClient; labels: ReadonlyMap<string, string> } | null>(null);
  const [projectAttempt, setProjectAttempt] = useState(0);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [agent, setAgent] = useState<SpawnHarness>("claude");
  const [openTab, setOpenTab] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingLaunch, setPendingLaunch] = useState<{ client: AgentsClient } | null>(null);
  const launchLifetime = useRef<AbortController | null>(null);
  const submission = useRef<{ intent: string; id: string } | null>(null);
  // Menus portal into the dialog: outside a modal <dialog> the page is inert.
  const [menuHost, setMenuHost] = useState<HTMLDivElement | null>(null);
  const computer = launchable.find((entry) => entry.computerId === (folderTarget?.runtimeSlot ?? computerId)) ?? null;
  const agentLabel = TASK_AGENTS.find((entry) => entry.id === agent)?.label ?? agent;

  // The dialog stays mounted: each open starts on the computer the page is showing.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setComputerId(openingComputerId);
    else setPendingLaunch(null);
  }
  const loadFrom = computer?.computerId ?? null;
  const projectClient = computer?.client ?? null;
  const busy = pendingLaunch !== null;
  useLayoutEffect(() => {
    if (!open || !projectClient) return;
    const lifetime = new AbortController();
    launchLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      launchLifetime.current = null;
    };
  }, [open, loadFrom, projectClient, folderTarget]);

  function closeDialog() {
    launchLifetime.current?.abort();
    setPendingLaunch(null);
    onClose();
  }
  const scopedProjects = projectList?.computerId === loadFrom ? projectList : null;
  const projects = scopedProjects?.ids ?? [];
  const projectId = folderTarget?.projectId ?? scopedProjects?.selected ?? null;
  const labels = projectLabels?.computerId === loadFrom && projectLabels.client === projectClient ? projectLabels.labels : null;
  const folderName = folderTarget ? `~/${folderTarget.folderPath}` : null;
  const projectName = folderName ?? (projectId ? labels?.get(projectId) ?? projectId : null);
  const loading = !folderTarget && (projectsLoading || !scopedProjects);
  const projectsUnavailable = !folderTarget && !loading && scopedProjects?.failed;
  function chooseProject(selected: string | null) {
    setProjectList(current => current && current.computerId === loadFrom ? { ...current, selected } : current);
  }
  useEffect(() => {
    if (!open || !loadFrom || folderTarget) return;
    const controller = new AbortController();
    setProjectsLoading(true);
    const workspaceProjects = loadProjects(loadFrom, controller.signal);
    if (projectClient?.projectChoices) {
      Promise.all([workspaceProjects, projectClient.projectChoices(controller.signal)]).then(([ids, choices]) => {
        if (controller.signal.aborted) return;
        const workspaceIds = new Set(ids);
        const labels = new Map(choices.filter(({ id }) => workspaceIds.has(id)).map(({ id, name }) => [id, name]));
        setProjectLabels({ computerId: loadFrom, client: projectClient, labels });
      }, (failure: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[agents] project names unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      });
    }
    workspaceProjects.then((ids) => {
      if (controller.signal.aborted) return;
      setProjectsLoading(false);
      const valid = ids.filter((id) => SpawnRequestSchema.shape.projectId.safeParse(id).success);
      setProjectList(current => ({ computerId: loadFrom, ids: valid, failed: false,
        selected: current?.computerId === loadFrom && current.selected && valid.includes(current.selected) ? current.selected : null }));
    }, (failure: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[agents] project list failed:", failure instanceof Error ? failure.name : "unknown_error");
      setProjectsLoading(false);
      setProjectList({ computerId: loadFrom, ids: [], selected: null, failed: true });
    });
    return () => controller.abort();
  }, [open, loadFrom, loadProjects, projectAttempt, projectClient, folderTarget]);

  async function submit() {
    const picker = launchLifetime.current?.signal;
    if (!computer?.client || !picker || loading || projectsUnavailable || busy) return;
    const lifetime = scopeSignal ? AbortSignal.any([picker, scopeSignal]) : picker;
    if (lifetime.aborted) return;
    if (!task.trim()) { setError("Describe the task"); return; }
    const intent = JSON.stringify([computer.computerId, task.trim(), agent, projectId, folderTarget?.folderPath, openTab]);
    if (submission.current?.intent !== intent) submission.current = { intent, id: randomRequestId() };
    const parsed = SpawnRequestSchema.safeParse({
      target: "tab", harness: agent, name: taskName(task), task: task.trim(), ...(projectId ? { projectId } : {}),
      ...(folderTarget ? { cwd: folderTarget.folderPath } : {}),
      background: !openTab, lifetime: "outlive", keep: true, pinSide: false, clientRequestId: submission.current.id,
    });
    if (!parsed.success) { setError("Check the task and project"); return; }
    const launch = { client: computer.client };
    setPendingLaunch(launch);
    setError(null);
    try {
      const { node } = await launch.client.spawn(parsed.data);
      // A confirmed start continues on its runtime. Only the current picker can open its result.
      if (lifetime.aborted) return;
      submission.current = null;
      setTask("");
      onStarted(node, computer.computerId);
      closeDialog();
    } catch (failure: unknown) {
      if (lifetime.aborted) return;
      setError((failure instanceof AgentsClientError && ERROR_COPY[failure.code]) || "Couldn't start the task · try again");
    } finally {
      setPendingLaunch(current => current === launch ? null : current);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  }

  const steps = [
    computer ? `Starts ${agentLabel} on ${computer.name}${projectName ? ` in ${projectName}` : ""}` : folderTarget ? "Reconnect the computer that owns this folder" : "Choose the computer that will run this task",
    openTab ? "Opens in a new tab" : "Runs in the background · status in Agents",
    "Pings you when it needs a decision",
  ];

  return <Dialog open={open} onClose={closeDialog} tone="studio" aria-label="New task" className="agents-new-task">
    <div className="agents-new-task-inner" ref={setMenuHost} onKeyDown={onKeyDown}>
      <header className="agents-new-task-head">
        <h2>New task</h2>
        <IconButton icon={X} label="Close" onClick={closeDialog} />
      </header>
      <div className="agents-new-task-body">
        <div className="agents-new-task-form">
          <div className="agents-new-task-prompt">
            <textarea aria-label="Describe the task" autoFocus rows={3} maxLength={8000} value={task} placeholder="Describe the task. The agent starts on it right away."
              onChange={(event) => { setTask(event.target.value); setError(null); }} />
            {projectName && !folderTarget ? <div className="agents-new-task-chips"><Pill tone="info">@{projectName}</Pill></div> : null}
          </div>
          <div className="agents-new-task-row">
            <span className="agents-new-task-label">{folderTarget ? "Folder" : "Project"}</span>
            {folderTarget ? <div className="agents-new-task-select"><Folder aria-hidden size={16} /><span>{folderName}</span></div> : projectsUnavailable ? <>
              <span role="status">Projects unavailable</span>
              <Button tone="studio" variant="ghost" aria-label="Retry projects" onClick={() => setProjectAttempt(attempt => attempt + 1)}>Retry</Button>
            </> : <Menu label="Project" align="start" container={menuHost} trigger={<button type="button" className="agents-new-task-select" disabled={!computer || loading}>
              <Folder aria-hidden size={16} /><span>{projectName ?? "No project"}</span>
              <small>{!computer ? "" : loading ? "Loading projects…" : projectId ? "" : projects.length ? `${projects.length} on this computer` : "home folder"}</small><ChevronDown aria-hidden size={16} />
            </button>} sections={[{ id: "projects", items: [
              { id: "none", label: "No project", onSelect: () => chooseProject(null) },
              ...projects.map((id) => ({ id: `project:${id}`, label: labels?.get(id) ?? id, onSelect: () => chooseProject(id) })),
            ] }]} />}
          </div>
          <div className="agents-new-task-row">
            <span className="agents-new-task-label">Computer</span>
            {folderTarget ? <div className="agents-new-task-select"><HardDrive aria-hidden size={16} />
              <span>{computer?.name ?? "This computer is unavailable"}</span></div> : <Menu label="Computer" align="start" container={menuHost} trigger={<button type="button" className="agents-new-task-select" disabled={launchable.length === 0}>
              <HardDrive aria-hidden size={16} /><span>{computer?.name ?? (launchable.length ? "Choose a computer" : "No computer can start agents")}</span>
              <small>{[computer?.connection, computer?.running != null ? `${computer.running} ${computer.running === 1 ? "agent" : "agents"} running` : null].filter(Boolean).join(" · ")}</small><ChevronDown aria-hidden size={16} />
            </button>} sections={[{ id: "computers", items: launchable.map((entry) => ({
              id: `computer:${entry.computerId}`, label: entry.name, onSelect: () => setComputerId(entry.computerId),
            })) }]} />}
          </div>
          <div className="agents-new-task-row">
            <span className="agents-new-task-label" id="new-task-agent">Agent</span>
            <div className="agents-new-task-agents" role="radiogroup" aria-labelledby="new-task-agent">
              {TASK_AGENTS.map((entry, index) => <button key={entry.id} type="button" role="radio" aria-checked={agent === entry.id}
                tabIndex={agent === entry.id ? 0 : -1}
                onKeyDown={(event) => {
                  const step = RADIO_STEP[event.key];
                  if (!step) return;
                  event.preventDefault();
                  const next = (index + step + TASK_AGENTS.length) % TASK_AGENTS.length;
                  setAgent(TASK_AGENTS[next]!.id);
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
                }}
                className="agents-new-task-agent" onClick={() => setAgent(entry.id)}>
                <span aria-hidden><AgentMark agent={entry.mark} /></span>{entry.label}
              </button>)}
            </div>
          </div>
          <div className="agents-new-task-row agents-new-task-toggle">
            <span className="agents-new-task-label" />
            <label htmlFor="new-task-open-tab">Open it in a tab when it starts</label>
            <Switch id="new-task-open-tab" checked={openTab} onCheckedChange={setOpenTab} label="Open it in a tab when it starts" />
          </div>
        </div>
        <aside className="agents-new-task-next" aria-label="What happens next">
          <p>What happens next</p>
          <ol>{steps.map((step, index) => <li key={step}><span aria-hidden>{index + 1}</span><span>{step}</span></li>)}</ol>
        </aside>
      </div>
      <footer className="agents-new-task-foot">
        {error ? <p role="alert" className="agents-new-task-error">{error}</p> : null}
        <span className="agents-new-task-spacer" />
        <Button tone="studio" variant="ghost" onClick={closeDialog}>Cancel</Button>
        <Button tone="studio" disabled={busy || !computer || loading || projectsUnavailable} onClick={() => void submit()} data-testid="new-task-submit">
          {busy ? "Starting…" : "Start task"}<span className="agents-new-task-kbd" aria-hidden>{formatShortcut("Mod+Enter")}</span>
        </Button>
      </footer>
    </div>
  </Dialog>;
}
