import { Check, Folder } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { StudioSpaceColorSchema, type StudioSpace, type StudioSpaceItem } from "@matrix-os/contracts/studio";
import { Input } from "../../../Input.js";
import { folderDisplayPath } from "../../folder-browser/folder-browser-directory.js";
import { Choice, icons, Sheet } from "../ui/index.js";
import { computerLabel, ownerSpace, placeKey, workingFolderFor } from "./pageData.js";
import { PageButton, PagePlaceMark } from "./PageControls.js";
import type { LibraryPagesProps, PageDialog, PageSpaces, PlaceRow } from "./pageTypes.js";
import type { PagePreferences } from "./pagePreferences.js";
import { projectMeta, updateProject } from "./projectMeta.js";

const palette = [
  ["Amber", "yellow"], ["Blue", "blue"], ["Violet", "violet"], ["Teal", "cyan"],
  ["Rose", "pink"], ["Orange", "brown"], ["Green", "green"], ["Graphite", "slate"],
] as const;

export function StartFolderFields({ host, row, projects, computerId, path, change, disabled }: {
  host: LibraryPagesProps; row?: PlaceRow; projects: readonly PlaceRow[]; computerId?: string; path?: string;
  change(computerId: string, path?: string): void; disabled?: boolean;
}) {
  const fixedComputer = row?.scope.kind === "computer" ? row.scope.id : undefined;
  const available = host.places.Computers.filter((entry) => entry.scope.kind === "computer" && (!fixedComputer || entry.scope.id === fixedComputer));
  const options = available.map((entry) => ({
    id: entry.scope.id, text: computerLabel(entry), disabled: entry.unavailable || entry.computer?.connection !== "connected",
  }));
  const folders = projects.flatMap((entry) => entry.scope.kind === "project" && entry.scope.computerId === computerId && entry.path
    ? [{ id: entry.path, text: entry.label }] : []);
  if (path && !folders.some(({ id }) => id === path)) folders.push({ id: path, text: folderDisplayPath(path) });
  return <>
    <Choice compact label="Start folder" icon={Folder} value={path ?? ""} options={[{ id: "", text: "Home (~)" }, ...folders]}
      onChange={(folder) => { if (computerId) change(computerId, folder || undefined); }} disabled={!computerId || disabled} />
    <span>on</span>
    <Choice compact label="Start computer" value={computerId ?? ""} options={options}
      onChange={(id) => change(id)} disabled={!options.length || disabled} />
  </>;
}

async function saveOwnerSpace({
  controller, record, create, name, color, requestId, dispatch, seed, onCreate, onMembershipChanged,
}: {
  controller: PageSpaces["controller"]; record?: StudioSpace; create: boolean; name: string; color: string;
  requestId: string; dispatch: { canDispatch(): boolean; signal: AbortSignal }; seed?: StudioSpaceItem;
  onCreate(space: StudioSpace): void; onMembershipChanged?: () => void;
}) {
  const parsed = StudioSpaceColorSchema.safeParse(color);
  if (record && !create) {
    if (record.name !== name || (parsed.success && record.color !== parsed.data)) {
      await controller.update({ id: record.id, baseRevision: record.revision, name, ...(parsed.success ? { color: parsed.data } : {}) }, dispatch);
    }
    return;
  }
  if (!create) return;
  const space = record ?? await controller.create({
    name, requestId, color: parsed.success ? parsed.data : null, placement: { kind: "all" },
  }, dispatch);
  onCreate(space);
  if (!seed) return;
  const updated = await controller.setMembership({ id: space.id, baseRevision: space.revision, item: seed, present: true }, dispatch);
  onCreate(updated);
  onMembershipChanged?.();
}

function draftFromPlace(host: LibraryPagesProps, state: Extract<PageDialog, { kind: "edit" }>, record: StudioSpace | undefined, preferences: PagePreferences) {
  const { row } = state;
  const existing = row && preferences.appearance(row);
  const kind = row?.scope.kind ?? "space";
  const origin = row ?? state.seed?.project;
  const initial = existing?.start ?? (origin && workingFolderFor(origin, host, record));
  const computerId = initial?.computerId ?? host.lastComputerId ?? host.places.Computers.find((entry) => entry.computer?.connection === "connected")?.scope.id;
  const icon = kind === "project" ? "Code" : kind === "computer" ? "Laptop" : "Layers";
  return { name: row ? preferences.label(row) : "", icon: existing?.icon ?? icon, color: existing?.color ?? "yellow", computerId, path: initial?.path };
}

interface PlaceEditorProps {
  host: LibraryPagesProps; state: Extract<PageDialog, { kind: "edit" }>; records: readonly StudioSpace[];
  preferences: PagePreferences; close(): void;
}

function editorDetails({ host, state, preferences, row, kind, name, record, armed }: {
  host: LibraryPagesProps; state: PlaceEditorProps["state"]; preferences: PagePreferences; row?: PlaceRow;
  kind: PlaceRow["scope"]["kind"]; name: string; record?: StudioSpace; armed: boolean;
}) {
  const title = kind === "space" ? row ? "Edit Space" : "New Space" : `Edit ${kind}`;
    const rename = row && kind === "project" ? host.renameProject?.(row) : undefined;
  const unavailable = kind === "space" && (!armed || (!!row && !record));
  const duplicate = kind === "project" && host.places.Projects.some((other) => row && placeKey(other) !== placeKey(row)
    && preferences.label(other).toLowerCase() === name.toLowerCase());
  const projects = kind === "space" && row ? preferences.projectsFor(row)
    : kind === "project" && row ? host.places.Projects.filter((project) => project.scope.id === row.scope.id)
    : state.seed?.project ? [state.seed.project] : host.places.Projects;
  const mark = row ?? { key: "", scope: { kind: "space", id: "" } as const, label: name };
  const button = row ? "Save changes" : "Create Space";
  const seedFact = state.seed?.tab && host.spaces?.facts.find(({ rowKey }) => rowKey === state.seed?.tab?.key);

  return { title, rename, unavailable, duplicate, projects, mark, button, seedFact };
}

function usePlaceEditor({ host, state, records, preferences, close }: PlaceEditorProps) {
  const row = state.row;
  const kind = row?.scope.kind ?? "space";
  const record = ownerSpace(row, records);
  const existing = row && preferences.appearance(row);
  const [draft, setDraft] = useState(() => draftFromPlace(host, state, record, preferences));
  const changedStart = useRef(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const controller = host.spaces?.controller;
  const [authority] = useState(() => controller?.captureAuthority());
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const created = useRef<StudioSpace | null>(null);
  const [error, setError] = useState("");
  const name = draft.name.trim();
  const { title, rename, unavailable, duplicate, projects, mark, button, seedFact } =
    editorDetails({ host, state, preferences, row, kind, name, record, armed: Boolean(controller && authority) });

  function changeStart(computerId: string, path?: string) {
    changedStart.current = true;
    setDraft({ ...draft, computerId, path });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !name || duplicate || unavailable) return;
    const lifetime = new AbortController();
    pending.current = lifetime;
    setBusy(true);
    setError("");
    try {
      const canDispatch = () => !lifetime.signal.aborted && controller?.captureAuthority() === authority;
      let target = row;
      if (kind === "space" && controller) {
        await saveOwnerSpace({
          controller, record: record ?? created.current ?? undefined, create: !row, name, color: draft.color, requestId,
          dispatch: { canDispatch, signal: lifetime.signal }, seed: seedFact?.item,
          onCreate: (space) => { created.current = space; }, onMembershipChanged: host.spaces?.onMembershipChanged,
        });
        if (!canDispatch()) return;
        const space = created.current;
        if (space) target = { key: `user:${space.id}`, scope: { kind: "space", id: `user:${space.id}` }, label: space.name };
      } else if (row && name !== row.label) {
        if (rename) await rename(name);
        else if (kind === "computer" && host.updateComputer) await host.updateComputer(row, name);
      }
      if (!target || lifetime.signal.aborted) return;
      const metadata = updateProject(projectMeta(target.label, target.path), { title: name, icon: draft.icon, color: draft.color });
      preferences.saveAppearance(target, {
        icon: metadata.icon, color: kind === "space" ? undefined : metadata.color,
        name: kind === "project" && !rename || kind === "computer" && !host.updateComputer ? metadata.title : undefined,
        start: (changedStart.current || !row && !!state.seed?.project) && draft.computerId
          ? { computerId: draft.computerId, path: draft.path } : existing?.start,
      }, state.seed?.project);
      if (created.current) {
        host.spaces?.onCreated?.(created.current);
        host.onRoute({ kind: "overview", row: target });
      }
      close();
    } catch (failure: unknown) {
      if (lifetime.signal.aborted) return;
      console.warn("Library place edit failed", failure instanceof Error ? failure.name : "SaveError");
      setError(kind === "space" ? "Couldn’t save this Space. Check the name or reopen to try again." : `Couldn’t save this ${kind}. Try again.`);
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  return { row, kind, title, draft, setDraft, busy, error, name, unavailable, duplicate, projects, mark, button, changeStart, submit, pending };
}

export function PlaceEditor(props: PlaceEditorProps) {
  const { host, close } = props;
  const { row, kind, title, draft, setDraft, busy, error, name, unavailable, duplicate, projects, mark, button,
    changeStart, submit, pending } = usePlaceEditor(props);
  return <Sheet title={title} onClose={() => { if (!pending.current) close(); }} onSubmit={submit}
    footer={<>
      <PageButton onClick={close} disabled={busy}>Cancel</PageButton>
      <PageButton type="submit" variant="primary" disabled={!name || duplicate || unavailable || busy}>{busy ? "Saving…" : button}</PageButton>
    </>}>
    <label className="st-lib-place-name">
      <PagePlaceMark row={mark} appearance={draft} />
      <Input tone="studio" aria-label={kind === "space" ? "Space name" : `${kind === "project" ? "Project" : "Computer"} name`}
        placeholder={kind === "space" ? "Space name" : "Name"} maxLength={55} value={draft.name} disabled={busy}
        onFocus={(event) => event.target.select()} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
    </label>
    {kind === "project" && <p role={duplicate ? "alert" : undefined}>
      {duplicate ? "That project name is already taken." : "Only the display name and icon change. Folders keep their names."}
    </p>}
    <div><b>Color</b><div className="st-lib-place-palette" role="group" aria-label="Color">
      {palette.map(([label, color]) => <PageButton key={color} title={label} aria-label={label} aria-pressed={draft.color === color}
        disabled={busy} onClick={() => setDraft({ ...draft, color })}><span data-color={color}>{draft.color === color && <Check aria-hidden />}</span></PageButton>)}
    </div></div>
    <div><b>Icon</b><div className="st-lib-place-palette st-lib-place-symbols" role="group" aria-label="Place icon">
      {Object.entries(icons).map(([label, Mark]) => <PageButton key={label} title={label} aria-label={label} aria-pressed={draft.icon === label}
        data-color={draft.color} disabled={busy} onClick={() => setDraft({ ...draft, icon: label })}><Mark aria-hidden /></PageButton>)}
    </div></div>
    <div className="st-lib-launch-at"><span>Start new sessions in</span><StartFolderFields host={host} row={row}
      projects={projects} computerId={draft.computerId} path={draft.path} change={changeStart} disabled={busy} /></div>
    {unavailable && <p role="status">Space editing is unavailable.</p>}
    {error && <p role="alert">{error}</p>}
  </Sheet>;
}
