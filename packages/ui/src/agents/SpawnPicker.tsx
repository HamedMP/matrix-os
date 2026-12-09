import { useRef, useState } from "react";
import type { AgentNode, SpawnTarget } from "@matrix-os/contracts/agents-orchestration";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import { Switch } from "../studio/primitives/Switch.js";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import { randomRequestId } from "./request-id.js";
import { defaultSpawnForm, parseLabel, SPAWN_HARNESSES, SPAWN_TARGETS, spawnRequestFrom, type SpawnFormState } from "./spawn-form.js";
import { AppWindow, Columns2, Layers, Rows2, Server, X, type LucideIcon } from "lucide-react";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { isAgentMarkKind, type AgentMarkKind } from "../studio/primitives/primitive-model.js";
import "./spawn-picker.css";

const TARGET_ICON: Record<SpawnTarget, LucideIcon> = { split_right: Columns2, split_below: Rows2, tab: AppWindow, space: Layers, computer: Server };

const ERROR_COPY: Record<string, string> = {
  rate_limited: "Too many spawns right now · try again in a moment",
  too_deep: "Agents can nest at most 4 levels",
  unavailable: "Spawning is unavailable on this computer",
  invalid_request: "Check the folder and labels",
  not_found: "The parent is gone",
};

/**
 * 80.1 Spawn picker ("Open new…"): where it opens, which agent, its name, labels,
 * folder and computer, and lifetime switches. Inputs stay on error (spec Screen states).
 */
export function SpawnPicker({ open, onClose, client, parent, initialTarget, onSpawned }: {
  open: boolean;
  onClose(): void;
  client: AgentsClient;
  parent?: Pick<AgentNode, "id" | "name">;
  initialTarget?: SpawnTarget;
  onSpawned(node: AgentNode): void;
}) {
  const [form, setForm] = useState<SpawnFormState>(() => defaultSpawnForm(initialTarget));
  const [draftLabel, setDraftLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submissionId = useRef<string | null>(null);
  const set =<K extends keyof SpawnFormState>(key: K, value: SpawnFormState[K]) => setForm((current) => ({ ...current, [key]: value }));

  async function submit() {
    // One id from the first try until an agent exists: a retry after a lost answer finds that agent.
    submissionId.current ??= randomRequestId();
    const built = spawnRequestFrom({ ...form, labels: draftLabel.trim() ? [...form.labels, draftLabel] : form.labels }, parent?.id, submissionId.current);
    if (!built.ok) {
      setError(built.field === "name" ? "Give it a name" : built.field === "labels" ? "Labels are key=value, lowercase" : built.field === "target" ? "Needs cross-computer link" : "Check the folder");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { node } = await client.spawn(built.request);
      submissionId.current = null;
      onSpawned(node);
      setForm(defaultSpawnForm(initialTarget));
      setDraftLabel("");
      onClose();
    } catch (failure: unknown) {
      setError((failure instanceof AgentsClientError && ERROR_COPY[failure.code]) || "Something went wrong · Retry");
    } finally {
      setBusy(false);
    }
  }

  const harnessMark = (id: string): AgentMarkKind | null => { const kind = id === "agy" ? "antigravity" : id; return isAgentMarkKind(kind) ? kind : null; };
  const toggles = [
    ["background", "Open in the background", "Runs in background · card in parent."],
    ["endWithParent", "End with the parent", parent ? `Off: keeps running if ${parent.name} stops.` : "Only applies when spawned from a parent."],
    ["keep", "Keep and recover", "Comes back after a restart or reconnect."],
    ["pinSide", "Pin to the side", "Opens in right column."],
  ] as const;

  // Figma 80.1 (3190:157616): five target tiles, Run + Name, labels, folder + computer, lifetime switches.
  return <StudioDialog open={open} onClose={onClose} title="Open new…"
    footer={<div className="sp-footer">
      <span className="sp-hint">Also in {formatShortcut("Mod+K")} · and for agents: matrix spawn / matrix.spawn</span>
      <Button tone="studio" variant="ghost" size="md" onClick={onClose}>Cancel</Button>
      <Button tone="studio" size="md" disabled={busy} data-testid="spawn-submit" onClick={() => { void submit(); }}>
        {busy ? "Spawning…" : "Spawn"} <span aria-hidden="true" className="sp-kbd">{formatShortcut("Mod+Enter")}</span>
      </Button>
    </div>}>
    <form className="sp-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}
      onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void submit(); } }}>
      {parent ? <p className="sp-parent">Parent · {parent.name}</p> : null}
      <fieldset className="sp-targets" aria-label="Where it opens">
        {SPAWN_TARGETS.map((target) => {
          const disabled = target.id === "computer";
          const Icon = TARGET_ICON[target.id];
          return <button key={target.id} type="button" className="sp-target" disabled={disabled} aria-pressed={form.target === target.id}
            title={disabled ? "Needs cross-computer link" : undefined} onClick={() => set("target", target.id)}>
            <Icon aria-hidden size={16} strokeWidth={1.75} />
            <span className="sp-target-label">{target.label}</span>
            {target.shortcut ? <span className="sp-target-key">{formatShortcut(target.shortcut)}</span> : disabled ? <span className="sp-target-key" aria-hidden>›</span> : null}
          </button>;
        })}
      </fieldset>
      <div className="sp-grid">
        <label className="sp-field"><span className="sp-label">Run</span>
          <Select value={form.harness} onValueChange={(value) => set("harness", value as SpawnFormState["harness"])}>
            <SelectTrigger tone="studio" aria-label="Run"><SelectValue /></SelectTrigger>
            <SelectContent>{SPAWN_HARNESSES.map((harness) => {
              const mark = harnessMark(harness.id);
              return <SelectItem key={harness.id} value={harness.id}><span className="sp-run">{mark ? <AgentMark agent={mark} /> : null}{harness.label}</span></SelectItem>;
            })}</SelectContent>
          </Select>
        </label>
        <label className="sp-field"><span className="sp-label">Name</span>
          <input className="st-input" value={form.name} onChange={(event) => set("name", event.target.value)} maxLength={64} placeholder="site-redesign" />
        </label>
      </div>
      <div className="sp-field"><span className="sp-label">Labels</span>
        <div className="sp-labels">
          {form.labels.map((label) => <span key={label} className="sp-chip">
            {label}<button type="button" aria-label={`Remove ${label}`} onClick={() => set("labels", form.labels.filter((entry) => entry !== label))}><X aria-hidden size={10} /></button>
          </span>)}
          <input value={draftLabel} onChange={(event) => setDraftLabel(event.target.value)} placeholder="Add label" aria-label="Add label" className="sp-label-input"
            onKeyDown={(event) => {
              if (event.key === "Enter" && draftLabel.trim() && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                if (parseLabel(draftLabel)) { set("labels", [...form.labels, draftLabel.trim()]); setDraftLabel(""); }
                else setError("Labels are key=value, lowercase");
              }
            }} />
        </div>
      </div>
      <div className="sp-grid sp-grid-folder">
        <label className="sp-field"><span className="sp-label">Working folder</span>
          <input className="st-input" value={form.cwd} onChange={(event) => set("cwd", event.target.value)} placeholder="~/projects/site" />
        </label>
        <div className="sp-field"><span className="sp-label">Computer</span>
          <span className="sp-computer" title="Other computers need the cross-computer link"><span className="st-dot" data-state="connected" aria-hidden /><Server aria-hidden size={12} />This computer</span>
        </div>
      </div>
      <label className="sp-field"><span className="sp-label">First task (optional)</span>
        <textarea className="st-input sp-task" value={form.task} onChange={(event) => set("task", event.target.value)} rows={2} maxLength={8_000} />
      </label>
      <div className="sp-toggles">
        {toggles.map(([key, label, hint]) => <div key={key} className="sp-toggle">
          <div><p className="sp-toggle-title">{label}</p><p className="sp-toggle-hint">{hint}</p></div>
          <Switch checked={form[key]} onCheckedChange={(value) => set(key, value)} label={label} />
        </div>)}
      </div>
      {error ? <p role="alert" className="sp-error">{error}</p> : null}
    </form>
  </StudioDialog>;
}
