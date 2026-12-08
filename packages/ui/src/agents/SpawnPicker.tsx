import { useRef, useState } from "react";
import type { AgentNode, SpawnTarget } from "@matrix-os/contracts/agents-orchestration";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import { Switch } from "../studio/primitives/Switch.js";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import { randomRequestId } from "./request-id.js";
import { defaultSpawnForm, parseLabel, SPAWN_HARNESSES, SPAWN_TARGETS, spawnRequestFrom, type SpawnFormState } from "./spawn-form.js";
import { muted, border } from "./agent-styles.js";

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

  return <StudioDialog open={open} onClose={onClose} title="Open new…"
    footer={<div className="flex w-full items-center gap-2 text-xs">
      <span style={muted}>Also in {formatShortcut("Mod+K")} · and for agents: matrix spawn / matrix.spawn</span>
      <button type="button" className="ml-auto rounded-md px-2.5 py-1" onClick={onClose}>Cancel</button>
      <button type="button" disabled={busy} data-testid="spawn-submit" className="rounded-md px-2.5 py-1 font-medium disabled:opacity-60"
        style={{ background: "var(--studio-action-primary, var(--text-primary, var(--foreground)))", color: "var(--studio-action-primary-fg, var(--bg-surface, var(--background)))" }}
        onClick={() => { void submit(); }}>{busy ? "Spawning…" : "Spawn"} <span aria-hidden="true">{formatShortcut("Mod+Enter")}</span></button>
    </div>}>
    <form className="flex flex-col gap-3 text-xs" onSubmit={(event) => { event.preventDefault(); void submit(); }}
      onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void submit(); } }}>
      {parent ? <p className="text-right" style={muted}>Parent · {parent.name}</p> : null}
      <fieldset className="grid grid-cols-5 gap-2" aria-label="Where it opens">
        {SPAWN_TARGETS.map((target) => {
          const disabled = target.id === "computer";
          return <button key={target.id} type="button" disabled={disabled} aria-pressed={form.target === target.id}
            title={disabled ? "Needs cross-computer link" : undefined}
            onClick={() => set("target", target.id)}
            className="flex flex-col items-center gap-1 rounded-lg border px-2 py-2 disabled:opacity-50"
            style={{ ...border, ...(form.target === target.id ? { borderColor: "var(--studio-ring, var(--accent, #2563eb))", background: "var(--studio-surface-sunken, var(--bg-sunken, var(--muted)))" } : {}) }}>
            <span className="font-medium">{target.label}</span>
            {target.shortcut ? <span style={muted}>{formatShortcut(target.shortcut)}</span> : null}
          </button>;
        })}
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">Run
          <select value={form.harness} onChange={(event) => set("harness", event.target.value as SpawnFormState["harness"])} className="rounded-md border px-2 py-1" style={border}>
            {SPAWN_HARNESSES.map((harness) => <option key={harness.id} value={harness.id}>{harness.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">Name
          <input value={form.name} onChange={(event) => set("name", event.target.value)} maxLength={64} placeholder="site-redesign" className="rounded-md border px-2 py-1" style={border} />
        </label>
      </div>
      <div className="flex flex-col gap-1">
        <span>Labels</span>
        <div className="flex flex-wrap items-center gap-1 rounded-md border px-2 py-1" style={border}>
          {form.labels.map((label) => <span key={label} className="rounded px-1.5 py-0.5" style={{ background: "var(--studio-surface-sunken, var(--bg-sunken, var(--muted)))" }}>
            {label} <button type="button" aria-label={`Remove ${label}`} onClick={() => set("labels", form.labels.filter((entry) => entry !== label))}>×</button>
          </span>)}
          <input value={draftLabel} onChange={(event) => setDraftLabel(event.target.value)} placeholder="Add label" aria-label="Add label"
            onKeyDown={(event) => {
              if (event.key === "Enter" && draftLabel.trim() && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                if (parseLabel(draftLabel)) { set("labels", [...form.labels, draftLabel.trim()]); setDraftLabel(""); }
                else setError("Labels are key=value, lowercase");
              }
            }} className="min-w-24 flex-1 bg-transparent outline-none" />
        </div>
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-3">
        <label className="flex flex-col gap-1">Working folder
          <input value={form.cwd} onChange={(event) => set("cwd", event.target.value)} placeholder="~/projects/site" className="rounded-md border px-2 py-1" style={border} />
        </label>
        <div className="flex flex-col gap-1">Computer
          <span className="rounded-md border px-2 py-1" style={border} title="Other computers need the cross-computer link">● This computer</span>
        </div>
      </div>
      <label className="flex flex-col gap-1">First task (optional)
        <textarea value={form.task} onChange={(event) => set("task", event.target.value)} rows={2} maxLength={8_000} className="rounded-md border px-2 py-1" style={border} />
      </label>
      {([
        ["background", "Open in the background", "Stays out of your way; a card appears in the parent."],
        ["endWithParent", "End with the parent", parent ? `Off: keeps running if ${parent.name} stops.` : "Only applies when spawned from a parent."],
        ["keep", "Keep and recover", "Comes back after a restart or reconnect."],
        ["pinSide", "Pin to the side", "Always opens in the right column of this tab."],
      ] as const).map(([key, label, hint]) => <div key={key} className="flex items-center justify-between gap-3">
        <div><p className="font-medium">{label}</p><p style={muted}>{hint}</p></div>
        <Switch checked={form[key]} onCheckedChange={(value) => set(key, value)} label={label} />
      </div>)}
      {error ? <p role="alert" className="text-xs" style={{ color: "var(--studio-tint-text-failed, #B91C1C)" }}>{error}</p> : null}
    </form>
  </StudioDialog>;
}
