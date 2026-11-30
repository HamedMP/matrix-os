"use client";

import { useState } from "react";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { FactoryDevGithubTokenSchema } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import type { ChecklistStep, ChecklistStepId } from "./team-model.js";

const STEP_COPY: Record<ChecklistStepId, { title: string; todo: string; done: string }> = {
  github: { title: "Connect GitHub", todo: "Employees push branches and open pull requests on your repository.", done: "GitHub connected." },
  factory: { title: "Describe your factory", todo: "Tell Chat how your team builds: stages, reviews, checks and who merges.", done: "Your factory is written." },
  hire: { title: "Hire an employee", todo: "Pick a role, give them a name and a computer to work on.", done: "Your team has started." },
  assign: { title: "Assign your first card", todo: "Give the factory a card and watch it move through the stages.", done: "The first run has started." },
};

// Outside local mode `/status` only says the Matrix GitHub app is available on this computer, not that the
// owner's repository is installed or reachable, so the done copy says exactly that.
const GITHUB_APP_TODO = "Install the Matrix GitHub app on the factory's repository.";
const GITHUB_APP_AVAILABLE = "The Matrix GitHub app is available. Install it on each factory's repository so employees can open pull requests.";

export interface SetupChecklistProps {
  steps: readonly ChecklistStep[];
  next: ChecklistStepId | null;
  /** Local test mode: GitHub is a pasted development token instead of the Matrix GitHub app. */
  localMode: boolean;
  onSaveToken(token: string): Promise<boolean>;
  onDescribe?(): void;
  onHire(): void;
  onAssign?(): void;
}

/** The owner's first-run checklist. Done and next come from `/status` and what is loaded; it hides once everything is done. */
export function SetupChecklist({ steps, next, localMode, onSaveToken, onDescribe, onHire, onAssign }: SetupChecklistProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);
  const done = steps.filter((step) => step.done).length;
  const githubDone = steps.find((step) => step.id === "github")?.done ?? false;
  const showToken = localMode && tokenOpen;
  const actions: Record<ChecklistStepId, { label: string; run?: () => void } | null> = {
    github: localMode ? { label: githubDone ? "Change token" : "Paste a test token", run: () => setTokenOpen((open) => !open) } : null,
    factory: { label: "Describe in Chat", run: onDescribe },
    hire: { label: "Hire", run: onHire },
    assign: { label: "New task", run: onAssign },
  };

  return <section className="ct-setup" aria-label="Set up your factory" data-slot="control-tower-setup-checklist">
    <div className="ct-setup__head">
      <h2 className="ct-setup__title">Set up your factory</h2>
      <span className="ct-muted" style={{ fontSize: 12 }}>{done} of {steps.length} done</span>
      <span className="ct-setup__meter" aria-hidden><span style={{ width: `${(done / steps.length) * 100}%` }} /></span>
      <button type="button" className="ct-icon-btn" style={{ marginLeft: "auto" }} aria-expanded={!collapsed}
        aria-label={collapsed ? "Show setup steps" : "Hide setup steps"} onClick={() => setCollapsed((value) => !value)}>
        {collapsed ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
      </button>
    </div>
    {collapsed ? null : <>
      <ol className="ct-setup__steps">
        {steps.map((step, index) => {
          const copy = STEP_COPY[step.id];
          const action = actions[step.id];
          const isNext = step.id === next;
          const text = step.id === "github" && !localMode ? (step.done ? GITHUB_APP_AVAILABLE : GITHUB_APP_TODO) : step.done ? copy.done : copy.todo;
          return <li key={step.id} className="ct-step" data-done={step.done ? "" : undefined} data-next={isNext ? "" : undefined}
            aria-current={isNext ? "step" : undefined}>
            <span className="ct-step__mark" aria-hidden>{step.done ? <Check size={13} strokeWidth={3} /> : index + 1}</span>
            <span className="ct-step__body">
              <span className="ct-step__title">{copy.title}<span className="sr-only">{step.done ? " (done)" : isNext ? " (next)" : ""}</span></span>
              <span className="ct-step__text">{text}</span>
              {action?.run && (isNext || (step.id === "github" && step.done && localMode))
                ? <span className="ct-step__action">
                  {isNext ? <Button size="sm" onClick={action.run} aria-expanded={step.id === "github" ? tokenOpen : undefined}>{action.label}</Button>
                    : <button type="button" className="ct-link" style={{ marginLeft: -10, height: 26 }} aria-expanded={tokenOpen} onClick={action.run}>{action.label}</button>}
                </span> : null}
            </span>
          </li>;
        })}
      </ol>
      {showToken ? <DevTokenForm onSave={async (token) => {
        const saved = await onSaveToken(token);
        if (saved) setTokenOpen(false);
        return saved;
      }} /> : null}
    </>}
  </section>;
}

/**
 * Local test mode, owner only: local employees need a GitHub token for one test
 * repo. The token is sent once to the owner route and never shown again.
 */
export function DevTokenForm({ onSave }: { onSave(token: string): Promise<boolean> }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = FactoryDevGithubTokenSchema.safeParse(token);
    if (!parsed.success) {
      setError("This does not look like a GitHub token. Paste a fine-grained token (github_pat_…).");
      return;
    }
    setError(undefined);
    setSaving(true);
    try {
      if (await onSave(parsed.data)) setToken("");
    } finally {
      setSaving(false);
    }
  };
  return <form className="ct-token" aria-label="GitHub token for local employees" onSubmit={(event) => void submit(event)} data-slot="control-tower-dev-token">
    <p className="ct-quiet" style={{ fontSize: 13, lineHeight: "18px" }}>
      This computer runs in local test mode. Create a fine-grained token for one test repository with read and write access to contents,
      pull requests and issues. It is saved only on this computer and never shown again.
    </p>
    <div className="ct-token__row">
      <Input label="Fine-grained token" id="control-tower-dev-github-token" type="password" autoComplete="off" spellCheck={false} placeholder="github_pat_…"
        value={token} onChange={(event) => setToken(event.target.value)} error={error} />
      <Button type="submit" disabled={saving || !token}>{saving ? "Saving…" : "Save token"}</Button>
    </div>
  </form>;
}
