import { useEffect, useRef, useState, type FormEvent } from "react";
import { Download, Github, Plus } from "lucide-react";
import { Button } from "../../Button.js";
import { Dialog } from "../../Dialog.js";
import type { StudioComputerIconKind } from "../icon-map.js";
import { MachineChip } from "../primitives/MachineChip.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import { PageTabs } from "../primitives/PageTab.js";

export type NewProjectResult = { ok: true } | { ok: false; message: string };

export interface NewProjectComputer {
  id: string;
  name: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  /** Why this computer cannot take a new project from here; its chip stays visible but Create is off. */
  unavailable?: string;
}

export interface NewProjectDialogProps {
  /** The computers a project could go on, as the sidebar lists them (Figma L5.1 Computer chips). */
  computers: readonly NewProjectComputer[];
  /** Preselected target: the computer whose "+" opened the dialog. Unknown ids fall back to the first available one. */
  computerId?: string;
  /** `url` is always `https://github.com/<owner>/<repo>`. The host clones, opens the project, and returns bounded copy on failure. */
  onClone(input: { url: string; computerId: string }): Promise<NewProjectResult>;
  onCreate(input: { name: string; computerId: string }): Promise<NewProjectResult>;
  onClose(): void;
}

const OWNER_REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/;
const FALLBACK_ERROR = "Couldn't create the project. Try again.";

/** "github.com/o/r", "https://github.com/o/r.git", "o/r" → "https://github.com/o/r"; anything else → null. */
export function normalizeGitHubRepo(input: string): string | null {
  const trimmed = input.trim().replace(/^https?:\/\//i, "").replace(/^(www\.)?github\.com\//i, "");
  const match = OWNER_REPO.exec(trimmed);
  if (!match || match[2] === "." || match[2] === "..") return null;
  return `https://github.com/${match[1]}/${match[2]}`;
}

/** Host copy is shown only when it is short; anything else falls back (the host logs the real error). */
function safeMessage(message: string): string {
  const text = message.trim();
  return text.length > 0 && text.length <= 160 ? text : FALLBACK_ERROR;
}

const MODES = [{ id: "repo", label: "From a repo" }, { id: "scratch", label: "From scratch" }] as const;
type Mode = (typeof MODES)[number]["id"];

function initialTarget(computers: readonly NewProjectComputer[], wanted: string | undefined): string {
  if (wanted && computers.some((computer) => computer.id === wanted)) return wanted;
  return (computers.find((computer) => !computer.unavailable) ?? computers[0])?.id ?? "";
}

/**
 * Figma L5.1 New project · from a repo `3184:122504` and L5.2 · from scratch `3184:123223`. Templates, the Folder
 * and Worktree fields, clone progress (L5.3) and the first-task board (L5.4) are not offered until they exist.
 */
export function NewProjectDialog({ computers, computerId, onClone, onCreate, onClose }: NewProjectDialogProps) {
  const [mode, setMode] = useState<Mode>("repo");
  const [target, setTarget] = useState(() => initialTarget(computers, computerId));
  const targetComputer = computers.find((computer) => computer.id === target);
  const blocked = !targetComputer || Boolean(targetComputer.unavailable);
  const [repo, setRepo] = useState("");
  const [name, setName] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const repoField = useRef<HTMLInputElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  // The field is active on open and on each tab (Figma L5.1/L5.2). This runs after the Dialog's own effect, so it
  // wins over showModal()'s default of focusing the first tab.
  useEffect(() => {
    (mode === "repo" ? repoField : nameField).current?.focus();
  }, [mode]);

  const url = normalizeGitHubRepo(repo);
  const repoInvalid = attempted && mode === "repo" && !url;
  const nameInvalid = attempted && mode === "scratch" && name.trim().length === 0;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (inFlight.current || blocked) return;
    setAttempted(true);
    if (mode === "repo" ? !url : name.trim().length === 0) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = mode === "repo" ? await onClone({ url: url!, computerId: target }) : await onCreate({ name: name.trim(), computerId: target });
      if (result.ok) onClose();
      else setError(safeMessage(result.message));
    } catch (failure: unknown) {
      console.warn("[studio] new project failed:", failure instanceof Error ? failure.name : "UnknownError");
      setError(FALLBACK_ERROR);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open tone="studio" aria-label="New project" className="st-new-project" onClose={() => { if (!busy) onClose(); }}>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <h2 className="st-dialog-title">New project</h2>
        <p className="st-dialog-desc">Start from a repo or from scratch.</p>
        <PageTabs label="New project from" items={MODES} value={mode} onChange={(id) => { setMode(id as Mode); setAttempted(false); setError(null); }} />
        {mode === "repo" ? (
          <div className="st-new-project-field">
            <label className="st-new-project-label" htmlFor="st-new-project-repo">Repository</label>
            <div className="st-new-project-repo">
              <Github aria-hidden />
              <input ref={repoField} id="st-new-project-repo" className="st-input" autoComplete="off" spellCheck={false} placeholder="github.com/owner/repo"
                value={repo} aria-invalid={repoInvalid || undefined} aria-describedby="st-new-project-repo-hint" disabled={busy}
                onChange={(event) => setRepo(event.target.value)} />
            </div>
            <p id="st-new-project-repo-hint" className="st-new-project-hint" data-invalid={repoInvalid || undefined}>
              {repoInvalid ? "Use a GitHub link like github.com/owner/repo." : "Private repos use the computer's GitHub login."}
            </p>
          </div>
        ) : (
          <div className="st-new-project-field">
            <label className="st-new-project-label" htmlFor="st-new-project-name">Name</label>
            <input ref={nameField} id="st-new-project-name" className="st-input" autoComplete="off" spellCheck={false} placeholder="pricing-site" maxLength={128}
              value={name} aria-invalid={nameInvalid || undefined} disabled={busy} onChange={(event) => setName(event.target.value)} />
          </div>
        )}
        <div className="st-new-project-field">
          <span className="st-new-project-label" id="st-new-project-computer">Computer</span>
          <div className="st-new-project-computers" role="group" aria-labelledby="st-new-project-computer">
            {computers.map((computer) => (
              <button key={computer.id} type="button" className="st-new-project-computer" aria-pressed={computer.id === target}
                data-unavailable={computer.unavailable ? "true" : undefined} disabled={busy} onClick={() => { setTarget(computer.id); setError(null); }}>
                <MachineChip name={computer.name} kind={computer.kind} connection={computer.connection} />
              </button>
            ))}
          </div>
          {targetComputer?.unavailable ? <p className="st-new-project-hint">{targetComputer.unavailable}</p> : null}
        </div>
        {error ? <p className="st-new-project-error" role="alert">{error}</p> : null}
        <div className="st-dialog-footer">
          <Button tone="studio" variant="ghost" size="sm" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button tone="studio" variant="primary" size="sm" type="submit" aria-busy={busy} disabled={blocked}>
            {mode === "repo" ? <Download aria-hidden /> : <Plus aria-hidden />}
            {mode === "repo" ? (busy ? "Cloning…" : "Clone and open") : busy ? "Creating…" : "Create project"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
