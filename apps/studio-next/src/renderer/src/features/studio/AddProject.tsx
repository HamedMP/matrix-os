import { Download, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { create } from "zustand";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { newTerminal } from "@/features/terminals/actions";
import { BrandLogo, Button, cx, Dialog, Dot, Field, Icon, Input, PageTabs } from "@matrix-os/studio-ui";
import { useSidebarGroups } from "./collapse";
import { computerIcon } from "./LaunchPicker";
import { createProject, ProjectError, useProjectsStore, type NewProject } from "./projects";

/**
 * Add project (Figma L5.1 `3184:122504` from a repo, L5.2 `3184:123223` from scratch): pick the
 * computer, clone or create, then open a terminal in it. Open with `openAddProject(computer?)`.
 */

export const useAddProject = create<{ computer: string | null; open: boolean }>(() => ({ computer: null, open: false }));
export function openAddProject(computer?: string | null): void {
  useAddProject.setState({ open: true, computer: computer ?? null });
}

type Mode = "github" | "scratch";
const TABS = [{ value: "github" as const, label: "From a repo" }, { value: "scratch" as const, label: "From scratch" }];

/** "github.com/org/repo", "org/repo" or a full URL become an https clone URL; anything else is null. */
export function repoUrl(value: string): string | null {
  const text = value.trim().replace(/\.git$/, "");
  const short = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/.exec(text);
  if (short) return `https://github.com/${short[1]}/${short[2]}`;
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})\/?$/.exec(text);
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}

/** The folder name the gateway will use: lower-case, dashes. */
export function slugFor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
}

const ERROR_TEXT: Record<ProjectError["code"], string> = {
  exists: "A project with that name is already on this computer.",
  invalid: "Check the repository or name.",
  busy: "Too many at once. Try again in a moment.",
  failed: "Couldn't add the project. Try again in a moment.",
};

export function AddProjectDialog() {
  const open = useAddProject((state) => state.open);
  if (!open) return null;
  return <AddProject />;
}

function AddProject() {
  const client = useClient();
  const { computers } = useComputers();
  const preset = useAddProject((state) => state.computer);
  const usable = computers.filter((computer) => computer.health !== "offline" && computer.kind !== "this-mac");
  const [mode, setMode] = useState<Mode>("github");
  const [repo, setRepo] = useState("");
  const [name, setName] = useState("");
  const [computer, setComputer] = useState<string | undefined>(preset ?? usable[0]?.slot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One request id per dialog: a double submit returns the same project.
  const [requestId] = useState(() => `req_studio_${crypto.randomUUID().replace(/-/g, "")}`);
  const close = () => useAddProject.setState({ open: false, computer: null });

  const url = repoUrl(repo);
  const folder = mode === "github" ? (url ? url.split("/").pop()! : "") : slugFor(name);
  const ready = Boolean(computer) && !busy && (mode === "github" ? Boolean(url) : folder.length > 0);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!ready || !computer) return;
    setBusy(true);
    setError(null);
    const input: NewProject = mode === "github" ? { mode: "github", url: url! } : { mode: "scratch", name: name.trim() };
    try {
      const project = await createProject(client, computer, input, requestId);
      await useProjectsStore.getState().refresh(client, computer);
      // Show it: open its computer and project groups, then a terminal in it.
      const groups = useSidebarGroups.getState();
      if (groups.groups[`computer:${computer}`] === false) groups.toggle(`computer:${computer}`, true);
      close();
      const ctx = shellContext(client);
      ctx.notify({ id: "project-added", tone: "success", title: `${project.name} added` });
      void newTerminal(ctx, computer, { project: { id: project.id, cwd: project.cwd } });
    } catch (caught: unknown) {
      console.warn("[studio] add project failed", caught instanceof Error ? caught.message : "unknown");
      setError(ERROR_TEXT[caught instanceof ProjectError ? caught.code : "failed"]);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={close}
      title="New project"
      description="Start from a repo or from scratch."
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="primary" icon={mode === "github" ? Download : Plus} loading={busy} disabled={!ready} onClick={() => void submit()}>
            {mode === "github" ? "Clone and open" : "Create and open"}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <PageTabs label="Start from" value={mode} onChange={(next) => { setMode(next); setError(null); }} tabs={TABS} />
        {mode === "github" ? (
          <Field label="Repository" hint="Private repos use the computer's GitHub login." {...(error ? { error } : {})}>
            {(id) => (
              <span className="flex items-center gap-2">
                <BrandLogo brand="github" size={16} />
                <Input id={id} data-autofocus value={repo} onChange={(event) => setRepo(event.target.value)} placeholder="github.com/owner/repo" className="flex-1" invalid={Boolean(repo) && !url} maxLength={300} spellCheck={false} />
              </span>
            )}
          </Field>
        ) : (
          <Field label="Name" {...(error ? { error } : {})}>
            {(id) => <Input id={id} data-autofocus value={name} onChange={(event) => setName(event.target.value)} placeholder="billing-api" maxLength={128} />}
          </Field>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="type-small-medium text-text-primary">Computer</span>
          <div role="radiogroup" aria-label="Computer" className="flex flex-wrap gap-1.5">
            {usable.map((candidate) => (
              <button
                key={candidate.slot}
                type="button"
                role="radio"
                aria-checked={candidate.slot === computer}
                onClick={() => setComputer(candidate.slot)}
                className={cx(
                  "type-small-medium flex h-6 items-center gap-1.5 rounded-full border px-2",
                  candidate.slot === computer ? "border-text-primary bg-surface-hover text-text-primary" : "border-border-default text-text-muted hover:bg-surface-hover",
                )}
              >
                <Dot tone={candidate.health === "online" ? "done" : "working"} />
                <Icon icon={computerIcon(candidate.kind)} size={12} />
                {candidate.label}
              </button>
            ))}
            {usable.length === 0 ? <span className="type-small text-text-muted">No computer is online.</span> : null}
          </div>
        </div>
        <Field label="Folder">
          {(id) => <Input id={id} value={folder ? `~/projects/${folder}` : ""} placeholder="~/projects/…" readOnly disabled />}
        </Field>
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
