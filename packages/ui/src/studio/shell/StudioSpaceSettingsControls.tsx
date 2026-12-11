import { useLayoutEffect, useRef, useState } from "react";
import { Bookmark, GitBranch, Monitor, Palette, Pencil, Trash2 } from "lucide-react";
import { isMatrixClientError } from "@matrix-os/client";
import {
  COMPUTER_IDENTITY_COLORS, STUDIO_LEGACY_SPACE_COLORS, StudioSpaceLinkedProjectSchema, StudioSpaceUpdateInputSchema,
  studioSpaceComputerKey, type StudioSpace, type StudioSpaceUpdateInput,
} from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import type { SidebarSources } from "../model/sidebar-model.js";
import { Menu } from "./Menu.js";
import { ScopeFact } from "./ScopePageChrome.js";
import type { StudioSpacesController } from "./studio-spaces.js";
import type { StudioSpaceLinkedFolder } from "./studio-space-inline-create.js";

const COLORS = [...new Set([...COMPUTER_IDENTITY_COLORS, ...STUDIO_LEGACY_SPACE_COLORS])];
const colorName = (color: string) => color.slice(0, 1).toUpperCase() + color.slice(1);
type SettingsPatch = Omit<StudioSpaceUpdateInput, "id" | "baseRevision">;
export type StudioSpaceProjectRepoResolver = (folder: StudioSpaceLinkedFolder, signal: AbortSignal) =>
  Promise<{ repoKey: string | null; isCurrent(): boolean }>;

export function StudioSpaceSettingsControls({ space, controller, sources, resolveProjectRepo, active = true }: {
  space: StudioSpace;
  controller: StudioSpacesController;
  sources: SidebarSources;
  resolveProjectRepo?: StudioSpaceProjectRepoResolver;
  active?: boolean;
}) {
  const [name, setName] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const activeLink = useRef<AbortController | null>(null);
  const renameForm = useRef<HTMLFormElement | null>(null);
  const restoreRenameFocus = useRef(false);
  useLayoutEffect(() => () => activeLink.current?.abort(), [active, resolveProjectRepo, space.id]);

  const run = async (send: () => Promise<unknown>) => {
    if (pending.current) return false;
    const authority = controller.captureAuthority();
    if (!authority) return false;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (controller.getSnapshot().status !== "ready") await controller.refresh();
      const snapshot = controller.getSnapshot();
      if (controller.captureAuthority() !== authority) return false;
      if (snapshot.status !== "ready" || !snapshot.spaces.some((entry) => entry.id === space.id && entry.revision === space.revision)) {
        throw new DOMException("Studio Space changed", "InvalidStateError");
      }
      await send();
      return controller.captureAuthority() === authority;
    } catch (issue) {
      if (controller.captureAuthority() === authority && !(issue instanceof DOMException && issue.name === "AbortError")) {
        console.warn("[studio-spaces] settings update failed", issue instanceof Error ? issue.name : "UnknownError");
        if (isMatrixClientError(issue) && issue.code === "conflict") {
          setError("This Space changed. Review its settings and try again.");
          void controller.refresh().catch((error: unknown) => {
            console.warn("[studio-spaces] settings refresh failed", error instanceof Error ? error.name : "UnknownError");
          });
        } else setError("Couldn't save the Space change. Try again.");
      }
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const change = (patch: SettingsPatch) => run(() => controller.update({ id: space.id, baseRevision: space.revision, ...patch }));
  const linkProject = async (folder: StudioSpaceLinkedFolder) => {
    if (!active || pending.current) return;
    const lifetime = new AbortController();
    activeLink.current = lifetime;
    try {
      await run(async () => {
        lifetime.signal.throwIfAborted();
        const authority = controller.captureAuthority();
        const proof = await resolveProjectRepo?.(folder, lifetime.signal);
        const current = () => !lifetime.signal.aborted && controller.captureAuthority() === authority
          && controller.getSnapshot().spaces.some((entry) => entry.id === space.id && entry.revision === space.revision)
          && (proof?.isCurrent() ?? true);
        if (!current()) return;
        const linkedProject = StudioSpaceLinkedProjectSchema.parse({ folder, ...(proof?.repoKey ? { repoKey: proof.repoKey } : {}) });
        await controller.update({ id: space.id, baseRevision: space.revision, linkedProject }, { signal: lifetime.signal, canDispatch: current });
      });
    } finally { activeLink.current = null; }
  };
  const closeRename = () => {
    restoreRenameFocus.current = renameForm.current?.contains(document.activeElement) ?? false;
    setName(null);
    setError(null);
  };
  const places = Object.entries(sources.ownerSpaces?.computers ?? {}).flatMap(([id, computer]) => {
    const source = sources.computers.find((entry) => entry.id === id);
    return source ? [{ source, computer, key: studioSpaceComputerKey(computer) }] : [];
  });
  const selected = space.placement.kind === "computer" ? studioSpaceComputerKey(space.placement.computer) : null;
  const projects = places.flatMap(({ source, computer, key }) => source.projects.flatMap((project) => {
    const linked = StudioSpaceLinkedProjectSchema.safeParse({ folder: { computer, path: project.folder } });
    return linked.success ? [{ id: `${key}/${project.id}`, label: `${project.name} · ${source.label}`, linkedProject: linked.data }] : [];
  }));

  return <>
    <ScopeFact icon={<Pencil strokeWidth={1.75} />} label="Name" detail={space.name}
      action={name === null ? <Button ref={(button) => {
        if (!button || !restoreRenameFocus.current) return;
        restoreRenameFocus.current = false;
        button.focus();
      }} tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => setName(space.name)}>Rename space</Button>
        : <form ref={renameForm} onSubmit={(event) => {
          event.preventDefault();
          const parsed = StudioSpaceUpdateInputSchema.safeParse({ id: space.id, baseRevision: space.revision, name });
          if (!parsed.success) { setError("Enter a space name of up to 120 characters."); return; }
          void change({ name: parsed.data.name }).then((ok) => { if (ok) closeRename(); });
        }} onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeRename(); }
        }}>
          <input className="st-row-rename" aria-label="Space name" autoFocus maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
          <Button tone="studio" variant="ghost" size="sm" type="submit" disabled={busy}>Save name</Button>
        </form>} />
    <ScopeFact icon={<Palette strokeWidth={1.75} />} label="Color" detail={space.color ? colorName(space.color) : "Default"}
      action={<Menu label="Space color" trigger={<Button tone="studio" variant="ghost" size="sm" disabled={busy}>Change color</Button>}
        sections={[{ id: "color", radio: true, items: [
          { id: "default", label: "Default", checked: space.color === null, onSelect: () => { void change({ color: null }); } },
          ...COLORS.map((color) => ({ id: color, label: colorName(color), checked: space.color === color, onSelect: () => { void change({ color }); } })),
        ] }]} />} />
    <ScopeFact icon={<Monitor strokeWidth={1.75} />} label="Computers" detail={selected ? places.find(({ key }) => key === selected)?.source.label ?? "One computer" : "Any computer"}
      action={<Menu label="Space computers" trigger={<Button tone="studio" variant="ghost" size="sm" disabled={busy}>Change computers</Button>}
        sections={[{ id: "computers", radio: true, items: [
          { id: "all", label: "Any computer", checked: selected === null, onSelect: () => { void change({ placement: { kind: "all" } }); } },
          ...places.map(({ key, source, computer }) => ({ id: key, label: source.label, checked: selected === key,
            onSelect: () => { void change({ placement: { kind: "computer", computer } }); } })),
        ] }]} />} />
    {projects.length > 0 || space.linkedProject ? <ScopeFact icon={<GitBranch strokeWidth={1.75} />} label="Project link"
      action={<Menu label="Link a project" trigger={<Button tone="studio" variant="ghost" size="sm" disabled={busy}>Link project</Button>}
        sections={[{ id: "projects", items: [
          ...projects.map(({ id, label, linkedProject }) => ({ id, label, onSelect: () => { void linkProject(linkedProject.folder); } })),
          ...(space.linkedProject ? [{ id: "unlink", label: "Remove project link", onSelect: () => { void change({ linkedProject: null }); } }] : []),
        ] }]} />} /> : null}
    <ScopeFact icon={<Bookmark strokeWidth={1.75} />} label="Pinned" detail={space.pinned ? "In the sidebar" : "Not pinned"}
      action={<Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => { void change({ pinned: !space.pinned }); }}>
        {space.pinned ? "Unpin space tab" : "Pin space tab"}
      </Button>} />
    <ScopeFact icon={<Trash2 strokeWidth={1.75} />} label={deleting ? `Delete ${space.name}?` : "Remove space"}
      action={deleting ? <>
        <Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => setDeleting(false)}>Cancel deletion</Button>
        <Button tone="studio" variant="destructive" size="sm" disabled={busy}
          onClick={() => { void run(() => controller.delete({ id: space.id, baseRevision: space.revision })); }}>Confirm delete space</Button>
      </> : <Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => setDeleting(true)}>Delete space</Button>} />
    {error ? <li role="alert">{error}</li> : null}
  </>;
}
