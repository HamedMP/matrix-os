import { useState } from "react";
import { CreateRaceRequestSchema, RACE_MAX_ENTRIES, RACE_MIN_ENTRIES, type Race } from "@matrix-os/contracts/agents-orchestration";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import { randomRequestId } from "./request-id.js";
import { muted, border } from "./agent-styles.js";

const RACERS = [
  { id: "claude", label: "Claude Code" }, { id: "codex", label: "Codex" }, { id: "opencode", label: "OpenCode" },
  { id: "pi", label: "Pi" }, { id: "agy", label: "Antigravity" }, { id: "hermes", label: "Hermes" },
] as const;
type Racer = (typeof RACERS)[number]["id"];
const ERROR_COPY: Record<string, string> = { rate_limited: "Three races are already running", invalid_request: "Check the project and the base branch", unavailable: "Racing is unavailable on this computer" };

/** 5.3e "Run on several agents": one task, 2–4 agents, each in its own worktree. Model and tests sit behind Advanced. */
export function RaceLauncher({ open, onClose, client, defaultProject = "", onStarted }: {
  open: boolean;
  onClose(): void;
  client: AgentsClient;
  defaultProject?: string;
  onStarted(race: Race): void;
}) {
  const [task, setTask] = useState("");
  const [projectId, setProjectId] = useState(defaultProject);
  const [racers, setRacers] = useState<Racer[]>(["claude", "codex"]);
  const [advanced, setAdvanced] = useState(false);
  const [baseRef, setBaseRef] = useState("");
  const [testCommand, setTestCommand] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function toggle(racer: Racer) {
    setRacers((current) => current.includes(racer) ? current.filter((entry) => entry !== racer) : current.length >= RACE_MAX_ENTRIES ? current : [...current, racer]);
  }

  async function start() {
    const parsed = CreateRaceRequestSchema.safeParse({
      projectId: projectId.trim(), task: task.trim(), entries: racers.map((harness) => ({ harness })),
      ...(baseRef.trim() ? { baseRef: baseRef.trim() } : {}), ...(testCommand.trim() ? { testCommand: testCommand.trim() } : {}),
      clientRequestId: randomRequestId(),
    });
    if (!parsed.success) {
      setError(racers.length < RACE_MIN_ENTRIES ? "Pick at least two agents" : !task.trim() ? "Describe the task" : "Pick a project (its folder name)");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onStarted(await client.races.create(parsed.data));
      setTask("");
      onClose();
    } catch (failure: unknown) {
      setError((failure instanceof AgentsClientError && ERROR_COPY[failure.code]) || "Something went wrong · Retry");
    } finally {
      setBusy(false);
    }
  }

  return <StudioDialog open={open} onClose={onClose} title="Run on several agents"
    footer={<div className="flex w-full items-center gap-2 text-xs">
      <span style={muted}>Also: matrix agents race</span>
      <button type="button" className="ml-auto rounded-md px-2.5 py-1" onClick={onClose}>Cancel</button>
      <button type="button" disabled={busy} data-testid="race-start" className="rounded-md px-2.5 py-1 font-medium disabled:opacity-60"
        style={{ background: "var(--studio-action-primary, var(--text-primary, var(--foreground)))", color: "var(--studio-action-primary-fg, var(--bg-surface, var(--background)))" }}
        onClick={() => { void start(); }}>{busy ? "Starting…" : `Race ${racers.length}`}</button>
    </div>}>
    <form className="flex flex-col gap-3 text-xs" onSubmit={(event) => { event.preventDefault(); void start(); }}>
      <label className="flex flex-col gap-1">Task
        <textarea value={task} onChange={(event) => setTask(event.target.value)} rows={3} maxLength={8_000} className="rounded-md border px-2 py-1" style={border} placeholder="Make the sidebar render 10k rows at 60 fps" />
      </label>
      <label className="flex flex-col gap-1">Project
        <input value={projectId} onChange={(event) => setProjectId(event.target.value)} placeholder="matrix-os" className="rounded-md border px-2 py-1" style={border} />
      </label>
      <fieldset className="flex flex-wrap gap-1.5" aria-label="Agents">
        {RACERS.map((racer) => {
          const chosen = racers.includes(racer.id);
          return <button key={racer.id} type="button" aria-pressed={chosen} disabled={!chosen && racers.length >= RACE_MAX_ENTRIES}
            onClick={() => toggle(racer.id)} className="rounded-full border px-2.5 py-1 disabled:opacity-50"
            style={{ ...border, ...(chosen ? { background: "var(--studio-surface-sunken, var(--bg-sunken, var(--muted)))", borderColor: "var(--studio-ring, var(--accent, #2563eb))" } : {}) }}>{racer.label}</button>;
        })}
      </fieldset>
      <p style={muted}>{racers.length} of 2–4 · each gets its own worktree and branch</p>
      <button type="button" className="self-start underline" style={muted} aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>Advanced</button>
      {advanced ? <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">Base branch
          <input value={baseRef} onChange={(event) => setBaseRef(event.target.value)} placeholder="main" className="rounded-md border px-2 py-1" style={border} />
        </label>
        <label className="flex flex-col gap-1">Test command
          <input value={testCommand} onChange={(event) => setTestCommand(event.target.value)} placeholder="pnpm exec vitest run" className="rounded-md border px-2 py-1" style={border} />
        </label>
      </div> : null}
      {error ? <p role="alert" style={{ color: "var(--studio-tint-text-failed, #B91C1C)" }}>{error}</p> : null}
    </form>
  </StudioDialog>;
}
