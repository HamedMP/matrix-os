import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Eye, Plus } from "lucide-react";
import { isHomeRelativeFolderPath, StudioCreateFolderRequestSchema } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { Input } from "../../Input.js";
import { Switch } from "../primitives/Switch.js";
import { createFolderInlineMode } from "../shell/inline-create-modes.js";
import { Menu } from "../shell/Menu.js";
import { FolderBrowserComputerMark } from "./FolderBrowserComputer.js";
import { FolderBrowserList } from "./FolderBrowserList.js";
import { folderBrowserError, folderChild, folderDisplayPath, folderParent, parseFolderPathInput, useFolderBrowserWrite, useFolderDirectory } from "./folder-browser-directory.js";
import type { FolderLocation } from "./folder-browser-directory.js";
import type { StudioFolderBrowserBinding, StudioFolderBrowserComputer } from "./folder-browser-host.js";

function Breadcrumbs({ path, onBrowse, disabled }: { path: string; onBrowse(path: string): void; disabled: boolean }) {
  const segments = path.split("/").filter(Boolean);
  return <nav className="st-folder-browser-breadcrumbs" aria-label="Folder breadcrumb">
    <button type="button" aria-label="Home folder" onClick={() => onBrowse("")} disabled={disabled || !path} aria-current={!path ? "location" : undefined}>~</button>
    {segments.map((segment, index) => {
      const prefix = segments.slice(0, index + 1).join("/");
      const current = index === segments.length - 1;
      return <span key={prefix}>
        <ChevronRight size={13} aria-hidden />
        <button type="button" onClick={() => onBrowse(prefix)} disabled={disabled || current} aria-current={current ? "location" : undefined}>{segment}</button>
      </span>;
    })}
  </nav>;
}

function LoadingFolders() {
  return <div className="st-folder-browser-loading" role="status">
    <span>Loading folders…</span>
    {[0, 1, 2, 3, 4].map((row) => <span className="st-folder-browser-skeleton" key={row} aria-hidden />)}
  </div>;
}

interface DirectoryProps {
  computer: StudioFolderBrowserComputer;
  binding: StudioFolderBrowserBinding;
  request: AbortSignal;
  initialPath: string;
  /** Every computer, when there is more than one; `browsable` marks the ones that can be listed now. */
  computers?: readonly (StudioFolderBrowserComputer & { browsable: boolean })[];
  onSwitchComputer?(computerId: StudioFolderBrowserComputer["computerId"]): void;
  onCancel(): void;
  onOpened(): void;
}

export function FolderBrowserDirectory({ computer, binding, request, initialPath, computers, onSwitchComputer, onCancel, onOpened }: DirectoryProps) {
  const [menuHost, setMenuHost] = useState<HTMLDivElement | null>(null);
  const { computerId } = computer;
  const [location, setLocation] = useState<FolderLocation>({ path: initialPath, includeHidden: false });
  const directory = useFolderDirectory(computerId, binding, request, location);
  const [pathDraft, setPathDraft] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, run: write, reset: resetWrite } = useFolderBrowserWrite(directory.signal, setError);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusListing = useRef(false);
  const newNameRef = useRef<HTMLInputElement>(null);

  const result = directory.result;
  const listing = result?.status === "ready" ? result.listing : null;
  const path = result?.status === "error" ? result.path : listing?.path ?? location.path;
  const pathText = pathDraft ?? folderDisplayPath(path);
  const canAct = !!listing && pathDraft === null;
  const createFolderFor = binding.createFolderFor;
  const mode = useMemo(() => {
    if (!isHomeRelativeFolderPath(path)) return null;
    const mkdir = createFolderFor?.(path);
    if (!mkdir) return null;
    return createFolderInlineMode({ mkdir: async (input, signal) => {
      if (signal.aborted || input.computerId !== computerId || input.parentFolder !== path) return { ok: false, code: "request_conflict" };
      if (!StudioCreateFolderRequestSchema.safeParse({ computerId, path, name: input.name, requestId: input.requestId }).success) {
        return { ok: false, code: "invalid_parent" };
      }
      const result = await mkdir(input, signal);
      return result.ok && result.folder !== folderChild(path, input.name) ? { ok: false, code: "request_conflict" } : result;
    } });
  }, [computerId, createFolderFor, path]);
  const place = { computerId, parentFolder: path };
  const candidate = selected ?? path;

  function browse(next: FolderLocation) {
    directory.cancel();
    resetWrite();
    setLocation(next);
    setPathDraft(null);
    setSelected(null);
    setError(null);
    setFolderName(null);
  }

  const go = (nextPath: string) => browse({ path: nextPath, includeHidden: location.includeHidden });
  const fromList = (nextPath: string) => {
    focusListing.current = true;
    go(nextPath);
  };

  useLayoutEffect(() => {
    if (listing && focusListing.current) {
      focusListing.current = false;
      listRef.current?.focus();
    }
  }, [listing]);
  const editingName = folderName !== null;
  useLayoutEffect(() => {
    if (editingName) newNameRef.current?.focus();
  }, [editingName]);

  function navigateFromInput() {
    const next = parseFolderPathInput(pathText);
    if (next === null || (!next.startsWith("/") && !isHomeRelativeFolderPath(next))) {
      setError(folderBrowserError("invalid_path"));
      return;
    }
    go(next);
  }

  function cancelCreate() {
    setFolderName(null);
    setError(null);
    queueMicrotask(() => createTrigger.current?.focus());
  }

  function openProject() {
    const open = binding.openProject;
    if (!canAct || !open || !isHomeRelativeFolderPath(candidate)) return;
    write("opening", async (signal) => {
      const result = await open(candidate, signal);
      if (signal.aborted) return;
      if (result.status === "opened") onOpened();
      else setError(folderBrowserError(result.code));
    });
  }

  function createFolder() {
    if (!canAct || !mode || folderName === null) return;
    const problem = mode.validate?.(folderName, place);
    if (problem) { setError(problem); return; }
    write("creating", async (signal) => {
      const result = await mode.submit(folderName, place, signal);
      if (signal.aborted) return;
      if (result.ok && result.folder !== undefined) go(result.folder);
      else if (!result.ok) setError(result.error);
    });
  }

  const pathInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    queueMicrotask(() => { if (!request.aborted) pathInput.current?.focus(); });
  }, [request]);

  return <div className="st-folder-browser-directory">
    <div className="st-folder-browser-body">
      <div className="st-folder-browser-target" ref={setMenuHost}>
        {computers && onSwitchComputer ? <Menu label="Computer" container={menuHost} sections={[{
          id: "computers", radio: true, items: computers.map((row) => ({
            id: row.computerId, label: row.name, checked: row.computerId === computerId, disabled: !row.browsable,
            ...(row.browsable ? {} : { subtitle: row.availability === "offline" ? "Offline" : "Can't browse right now" }),
            onSelect: () => { if (row.computerId !== computerId) { directory.cancel(); onSwitchComputer(row.computerId); } },
          })),
        }]} trigger={<button type="button" className="st-folder-browser-computer-switch" aria-label={`Computer: ${computer.name}`}>
          <FolderBrowserComputerMark computer={computer} />{computer.name}<ChevronDown size={14} aria-hidden />
        </button>} /> : <span><FolderBrowserComputerMark computer={computer} />{computer.name}</span>}
      </div>
      <Breadcrumbs path={isHomeRelativeFolderPath(path) ? path : ""} onBrowse={go} disabled={!!busy} />
      <form className="st-folder-browser-path" onSubmit={(event) => {
        event.preventDefault();
        if (!busy) navigateFromInput();
      }}>
        <Input ref={pathInput} tone="studio" aria-label="Folder path" value={pathText} disabled={!!busy}
          spellCheck={false} autoComplete="off" onChange={(event) => { setPathDraft(event.target.value); setError(null); }} />
        <Button type="submit" tone="studio" variant="outline" size="sm" disabled={!!busy}>Go</Button>
      </form>
      <div className="st-folder-browser-tools">
        <Button ref={createTrigger} tone="studio" variant="primary" size="sm" disabled={!canAct || !mode || !!busy || folderName !== null}
          aria-describedby={!mode && canAct ? "st-folder-browser-create-reason" : undefined}
          onClick={() => { setError(null); setFolderName(""); }}><Plus aria-hidden />New folder</Button>
        <label className="st-folder-browser-hidden"><Eye aria-hidden size={14} />
          <Switch checked={location.includeHidden} disabled={!!busy} label="Hidden folders"
            onCheckedChange={(includeHidden) => browse({ path, includeHidden })} />
          Hidden folders
        </label>
      </div>
      {!mode && canAct ? <p id="st-folder-browser-create-reason" className="st-folder-browser-hint">New folders can’t be created here.</p> : null}
      {folderName !== null ? <form className="st-folder-browser-create" onSubmit={(event) => { event.preventDefault(); createFolder(); }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) { event.preventDefault(); event.stopPropagation(); cancelCreate(); }
        }}>
        <span>{mode?.prefix?.(place)}</span>
        <Input ref={newNameRef} tone="studio" aria-label="Folder name" value={folderName}
          placeholder={mode?.placeholder(place)} disabled={!!busy} onChange={(event) => { setFolderName(event.target.value); setError(null); }} />
        <Button type="submit" tone="studio" variant="primary" size="sm" disabled={!!busy}>{busy === "creating" ? "Creating…" : "Create folder"}</Button>
        <Button type="button" tone="studio" variant="outline" size="sm" disabled={!!busy} onClick={cancelCreate}>Cancel</Button>
      </form> : null}
      {listing ? <FolderBrowserList key={`${path}/${location.includeHidden}/${location.cursor ?? ""}`} listing={listing} listRef={listRef} binding={binding} selected={selected}
        busy={!!busy} onSelect={setSelected} onBrowse={fromList} onUp={() => { if (path) fromList(folderParent(path)); }}
        onMore={(cursor) => browse({ path, includeHidden: location.includeHidden, cursor })} />
        : <div className="st-folder-browser-results">
          {result?.status === "error" ? <div className="st-folder-browser-list-error" role="alert">
            <p>{folderBrowserError(result.code)}</p>
            <Button tone="studio" variant="outline" size="sm" onClick={() => go(path)}>Retry</Button>
          </div> : <LoadingFolders />}
        </div>}
      {error ? <p className="st-folder-browser-error" role="alert">{error}</p> : null}
    </div>
    <div className="st-folder-browser-footer">
      <span className="st-folder-browser-candidate"><span>On {computer.name}</span><code>{folderDisplayPath(candidate)}</code></span>
      <Button tone="studio" variant="outline" size="sm" onClick={onCancel}>Cancel</Button>
      <Button tone="studio" variant="primary" size="sm" disabled={!canAct || !binding.openProject || !!busy || folderName !== null}
        onClick={openProject}>{busy === "opening" ? "Opening…" : "Open as project"}</Button>
      {canAct && !binding.openProject ? <p className="st-folder-browser-hint">Opening as a Project is unavailable on this computer.</p> : null}
    </div>
  </div>;
}
