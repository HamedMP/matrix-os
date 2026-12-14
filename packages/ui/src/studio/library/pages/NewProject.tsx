import { ArrowLeft, ChevronRight, FolderOpen, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { isHomeRelativeFolderPath, type StudioComputerId } from "@matrix-os/contracts/studio";
import { Checkbox } from "../../../Checkbox.js";
import { Input } from "../../../Input.js";
import { parseFolderPathInput, folderDisplayPath } from "../../folder-browser/folder-browser-directory.js";
import { useStudioFolderBrowser, type StudioFolderBrowserBinding, type StudioFolderBrowserHost } from "../../folder-browser/folder-browser-host.js";
import { StudioFolderBrowserDialog } from "../../folder-browser/StudioFolderBrowserDialog.js";
import { createCloneRequestIds } from "../../shell/git-url.js";
import { Choice, Flyout, Icon } from "../ui/index.js";
import { activeMachine, addFolder, destinationPath, identify } from "./projectOpen.js";
import { projectIngress } from "./projectIngress.js";
import { PageButton } from "./PageControls.js";
import type { LibraryPagesProps } from "./pageTypes.js";

interface Location { computerId: StudioComputerId; path: string }

function useProjectDraft(host: LibraryPagesProps) {
  const sources = host.folder?.computers ?? [];
  const computers = sources.map(({ computerId, availability }) => ({ id: computerId, ready: availability === "ready" }));
  const [name, setName] = useState("");
  const first = activeMachine(computers, [host.lastComputerId]);
  const initialFolder = (computerId: string) => computerId.startsWith("computer:") ? "~/projects" : "~";
  const [locations, setLocations] = useState<Location[]>(() => first ? [{ computerId: first, path: initialFolder(first) }] : []);
  const [existing, setExisting] = useState(false);
  const [createSpace, setCreateSpace] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [browse, setBrowse] = useState<{ anchor: HTMLElement; index: number }>();
  const pending = useRef<AbortController | null>(null);
  const [register] = useState(projectIngress);
  const [requestId] = useState(() => crypto.randomUUID());
  const [mkdirRequestId] = useState(() => createCloneRequestIds("req_folder_"));
  const browser = useStudioFolderBrowser();
  useEffect(() => () => pending.current?.abort(), []);
  const title = name.trim();
  const known = host.places.Projects.flatMap((row) => row.scope.kind === "project" && row.scope.computerId && row.path
    ? [{ projectId: row.scope.id, computerId: row.scope.computerId, path: row.path }] : []);
  const targets = locations.map((location) => ({
    ...location, parent: location.path, path: destinationPath("~", existing || !title ? location.path : `${location.path}/${title}`),
  }));
  const duplicate = targets.length === 1 && targets[0] && identify(known, targets[0].computerId, targets[0].path);
  const duplicatePlace = duplicate && host.places.Projects.find((row) => row.scope.kind === "project"
    && row.scope.id === duplicate.projectId && row.scope.computerId === targets[0]?.computerId);
  const problem = locations.some(({ path }) => !/^(?:~(?:\/|$)|\/|[A-Za-z]:[\\/])/.test(path.trim()) || /\p{Cc}/u.test(path))
    ? "Use a path starting with ~ or /." : !existing && title && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(title)
    ? "Use lowercase letters, digits and dashes, like matrix-studio."
    : !existing && title && host.places.Projects.some(({ label }) => label.toLowerCase() === title.toLowerCase())
    ? "That project name is taken. Choose another." : "";
  const available = computers.find((computer) => {
    if (!computer.ready || locations.some(({ computerId }) => computerId === computer.id)) return false;
    const binding = host.folder?.bindingFor(computer.id);
    return binding && !binding.signal.aborted && (existing ? binding.openProject || binding.onChoose : binding.createFolderFor);
  });
  const spaces = host.spaces;
  const spaceReady = spaces?.controller.getSnapshot().status === "ready";

  function change(index: number, patch: Partial<Location>) {
    setError("");
    setLocations((old) => old.map((entry, n) => n === index ? { ...entry, ...patch } : entry));
  }

  function browseFolders(anchor: HTMLElement, index: number, location: Location) {
    setBrowse({ anchor, index });
    const path = parseFolderPathInput(location.path);
    browser.open({ computerId: location.computerId, path: path && isHomeRelativeFolderPath(path) ? path : undefined });
  }

  let picker: StudioFolderBrowserHost | undefined;
  if (host.folder && browse) {
    const folderHost = host.folder;
    const index = browse.index;
    const computer = locations[index]?.computerId;
    function folderChoice(binding: StudioFolderBrowserBinding): StudioFolderBrowserBinding {
      return {
        ...binding, onChoose: binding.onChoose ? () => folderChoice(binding.onChoose!()) : undefined,
        async openProject(path, signal) {
          if (signal.aborted) return { status: "error", code: "target_changed" };
          change(index, { path: folderDisplayPath(path) });
          if (existing && !title) setName(path.split("/").filter(Boolean).at(-1) ?? "");
          return { status: "opened" };
        },
      };
    }
    picker = {
      computers: folderHost.computers.filter(({ computerId }) => computerId === computer),
      bindingFor(id) {
        const binding = id === computer ? folderHost.bindingFor(id) : null;
        return binding ? folderChoice(binding) : null;
      },
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    if (existing && duplicatePlace) {
      host.onRoute({ kind: "overview", row: duplicatePlace });
      return;
    }
    if (!host.folder || !title || problem || !targets.length) return;
    const lifetime = new AbortController();
    const folderHost = host.folder;
    pending.current = lifetime;
    setBusy(true);
    setError("");
    const fail = (message: string) => { if (!lifetime.signal.aborted) setError(message); };
    try {
      let project;
      try {
        project = addFolder(computers, known, title, targets);
      } catch (failure: unknown) {
        fail(failure instanceof Error ? failure.message : "Choose available folders.");
        return;
      }
      const result = await register({ host: folderHost, locations: project.locations, title, registerExisting: existing,
        observer: lifetime.signal, folderRequestId: mkdirRequestId });
      if ("error" in result) {
        fail(result.error);
        return;
      }
      if (!lifetime.signal.aborted && createSpace && spaceReady && spaces) {
        const authority = spaces.controller.captureAuthority();
        const space = await spaces.controller.create({ requestId, name: project.title, placement: { kind: "all" } },
          { signal: lifetime.signal, canDispatch: () => authority === spaces.controller.captureAuthority() });
        host.onProjectSpaceCreated?.(space, result.first);
      }
      if (!lifetime.signal.aborted) host.onProjectComplete?.();
    } catch (failure: unknown) {
      if (lifetime.signal.aborted) return;
      console.warn("Library project creation failed", failure instanceof Error ? failure.name : "ProjectError");
      fail("Couldn’t finish setting up this project. Try again.");
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  return { sources, name, setName, locations, setLocations, existing, setExisting, createSpace, setCreateSpace, error, setError, busy,
    browse, browser, title, targets, duplicatePlace, problem, available, spaceReady, initialFolder, change, browseFolders, picker, submit };
}

function ProjectLocations({ draft }: { draft: ReturnType<typeof useProjectDraft> }) {
  const { locations, sources, existing, busy, change, initialFolder, title, targets, browseFolders, setLocations } = draft;
  return <>{locations.map((location, index) => <div className="st-lib-link-folder" key={location.computerId}>
        <div className="st-lib-page-field">Computer<Choice label={index ? "Additional computer" : "Computer"} value={location.computerId}
          disabled={busy} options={sources.map(({ computerId, name, availability }) => ({
            id: computerId, text: availability === "ready" ? name : `${name} · Offline`,
            disabled: availability !== "ready" || locations.some((entry, n) => n !== index && entry.computerId === computerId),
          }))} onChange={(computerId) => change(index, { computerId, path: initialFolder(computerId) })} /></div>
        <label className="st-lib-page-field">{existing ? "Project folder" : "Location"}
          <Input tone="studio" value={location.path} maxLength={260} aria-label={index ? "Additional location" : existing ? "Project folder" : "Location"}
            disabled={busy} onChange={(event) => change(index, { path: event.target.value })} /></label>
        <Icon label="Choose folder" icon={FolderOpen} disabled={busy} onClick={(event) => browseFolders(event.currentTarget, index, location)} />
        {!!index && <Icon label="Remove location" icon={X} disabled={busy} action={() => setLocations(locations.filter((_, n) => index !== n))} />}
        <small className="st-lib-folder-preview"><FolderOpen aria-hidden />
          {targets[index]?.path}{!existing && !title ? " / project-name" : ""}</small>
      </div>)}</>;
}

function ProjectSubmit({ draft, onBack }: { draft: ReturnType<typeof useProjectDraft>; onBack(): void }) {
  const { error, problem, duplicatePlace, locations, existing, title, targets, busy } = draft;
  const issue = error || problem;
  const notice = issue || (duplicatePlace ? `Already linked to ${duplicatePlace.label}.`
    : !locations.length ? "No connected computers are available." : undefined);
  const maySubmit = existing && duplicatePlace || title && !problem && targets.length > 0;
  return <>
    {notice && <p role={issue ? "alert" : undefined}>{notice}</p>}
    <footer>
      <PageButton onClick={onBack} disabled={busy}>Cancel</PageButton>
      <PageButton type="submit" variant="primary" disabled={busy || !maySubmit}>{busy ? "Opening…" : existing ? "Open project" : "Create project"}</PageButton>
    </footer>
  </>;
}

export function NewProject({ host }: { host: LibraryPagesProps }) {
  const draft = useProjectDraft(host);
  const { name, setName, locations, setLocations, existing, setExisting, createSpace, setCreateSpace, setError, busy,
    browse, browser, available, spaceReady, initialFolder, picker, submit } = draft;
  return <section className="st-lib-page st-lib-create-view ph-no-capture" aria-label="New project">
    <div className="st-lib-create-crumb"><PageButton onClick={host.onBack} disabled={busy}><ArrowLeft aria-hidden />Back</PageButton>
      <ChevronRight size={14} aria-hidden />Projects</div>
    <div className="st-lib-page-body"><form className="st-lib-create-project" onSubmit={(event) => void submit(event)}>
      <h1>New project</h1>
      <div className="st-lib-create-segments" role="group" aria-label="Project folder type">
        <PageButton aria-pressed={!existing} disabled={busy} onClick={() => { setExisting(false); setError(""); }}>New folder</PageButton>
        <PageButton aria-pressed={existing} disabled={busy} onClick={() => { setExisting(true); setError(""); }}>Existing folder</PageButton>
      </div>
      <label className="st-lib-page-field">Project name<Input tone="studio" value={name} maxLength={60} placeholder="e.g. matrix-studio"
        disabled={busy} onChange={(event) => { setName(event.target.value); setError(""); }} /></label>
      <ProjectLocations draft={draft} />
      <PageButton className="st-lib-extra-link" disabled={busy || !available}
        onClick={available ? () => setLocations([...locations, { computerId: available.id, path: initialFolder(available.id) }]) : undefined}>
        <Plus aria-hidden />{available && !locations.length ? "Choose a computer" : "Add another computer"}</PageButton>
      <label className="st-lib-make-space">
        <Checkbox tone="studio" checked={createSpace} disabled={busy || !spaceReady}
          onCheckedChange={(checked) => setCreateSpace(checked === true)} />
        Create a Space for this project
      </label>
      <ProjectSubmit draft={draft} onBack={host.onBack} />
    </form></div>
    {browse && picker && browser.request && <Flyout anchor={browse.anchor} label="Choose folder" onClose={() => browser.close()} className="st-lib-folder-chooser">
      <StudioFolderBrowserDialog embedded host={picker} controller={browser} />
    </Flyout>}
  </section>;
}
