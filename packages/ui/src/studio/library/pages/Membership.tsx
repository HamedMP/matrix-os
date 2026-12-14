import { Check, Folder, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { Choice, Cut, PickerList, Sheet } from "../ui/index.js";
import { ownerSpace, placeKey, sessionFacts, sessionsFor, workingFolderFor } from "./pageData.js";
import { PageButton, PagePlaceMark, SessionMark } from "./PageControls.js";
import { StartFolderFields } from "./PlaceEditor.js";
import type { LibraryPagesProps, PageDialog, PlaceRow, SessionRow } from "./pageTypes.js";
import type { PagePreferences } from "./pagePreferences.js";
import type { StudioSpace } from "@matrix-os/contracts/studio";
import { linkTab } from "./spaceModel.js";

type Modal = Extract<PageDialog, { kind: "membership" }>;
const filters = ["All sessions", "Open tabs", "Agents", "Terminals", "Chats"].map((text) => ({ id: text, text }));

export function StartFolder({ host, row, record, preferences }: {
  host: LibraryPagesProps; row: PlaceRow; record?: StudioSpace; preferences: PagePreferences;
}) {
  const target = preferences.appearance(row)?.start ?? workingFolderFor(row, host, record);
  const [error, setError] = useState(false);
  return <div className="st-lib-launch-at">
    <span>Start new sessions in</span>
    <StartFolderFields host={host} row={row} projects={preferences.projectsFor(row)} computerId={target?.computerId} path={target?.path}
      disabled={!record} change={(computerId, path) => {
        try {
          const { name: _name, color: _color, ...appearance } = preferences.appearance(row) ?? {};
          preferences.saveAppearance(row, { ...appearance, start: { computerId, path } });
          setError(false);
        } catch (failure: unknown) {
          console.warn("Could not save Space start folder", failure instanceof Error ? failure.name : "StorageError");
          setError(true);
        }
      }} />
    {error && <small role="alert">Couldn’t save the start folder.</small>}
  </div>;
}

function membershipOptions(
  host: LibraryPagesProps, state: Modal, records: readonly StudioSpace[], preferences: PagePreferences, filter: string,
  overrides: Readonly<Record<string, boolean>>,
) {
  const { resource, place, tab } = state;
  const target = resource === "tab" || resource === "project";
  const project = resource === "project" || resource === "projects";
  const candidates = sessionsFor(host.model);
  const openKeys = new Set(host.openSessionKeys);
  const spaceFacts = new Map(host.spaces?.facts.map((fact) => [fact.rowKey, fact]));
  const spaces = host.places.Spaces.filter((entry) => ownerSpace(entry, records));
  const options = target ? spaces.map((entry) => ({ key: placeKey(entry), place: entry }))
    : project ? host.places.Projects.map((entry) => ({ key: placeKey(entry), place: entry }))
    : candidates.filter((row) => {
      const session = sessionFacts(row);
      return filter === "All sessions" || filter === "Open tabs" && openKeys.has(row.key)
        || filter === "Agents" && session.kind === "agent" || filter === "Terminals" && session.kind === "terminal"
        || filter === "Chats" && session.kind === "chat";
    }).map((entry) => ({ key: entry.key, tab: entry }));
  const items = options.flatMap((entry) => {
    const row = "place" in entry ? entry.place : undefined;
    const candidate = "tab" in entry ? entry.tab : tab;
    const space = target ? row : place;
    if (!space) return [];
    const linkedProject = resource === "projects" ? row : place;
    const stored = ownerSpace(space, records);
    const savedTabs = sessionsFor(host.model, space.scope);
    const fact = candidate && spaceFacts.get(candidate.key);
    const considered = project && linkedProject ? preferences.projectsFor(space).some((other) => placeKey(other) === placeKey(linkedProject))
      : !!candidate && savedTabs.some((saved) => saved.key === candidate.key);
    const checked = overrides[entry.key] ?? considered;
    const title = row?.label ?? (candidate ? sessionFacts(candidate).title : "");
    const session = !row && candidate ? sessionFacts(candidate) : undefined;
    const computer = host.places.Computers.find((item) => item.scope.id === session?.computerId);
    const details = target ? `${savedTabs.length} ${savedTabs.length === 1 ? "tab" : "tabs"}`
      : project ? host.places.Computers.find((computer) => row?.scope.kind === "project" && row.scope.computerId === computer.scope.id)?.label
      : [session?.kind, computer?.label].filter(Boolean).join(" · ");
    return [{ entry, row, candidate, space, linkedProject, stored, savedTabs, fact, checked, title, details }];
  });
  return items;
}

interface MembershipProps {
  host: LibraryPagesProps; state: Modal; records: readonly StudioSpace[];
  preferences: PagePreferences; close(): void; show(dialog: PageDialog | null): void;
}

function useMembership({ host, state, records, preferences }: MembershipProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All sessions");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const controller = host.spaces?.controller;
  const [authority] = useState(() => controller?.captureAuthority());
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const { resource, place, tab } = state;
  const target = resource === "tab" || resource === "project";
  const project = resource === "project" || resource === "projects";
  const title = target ? "Add to Space" : project ? "Add project" : "Add tabs";
  const label = tab ? sessionFacts(tab).title : place?.label;
  const items = membershipOptions(host, state, records, preferences, filter, overrides);
  const needle = query.trim().toLowerCase();
  const result = items.filter(({ title, details }) => `${title} ${details ?? ""}`.toLowerCase().includes(needle));
  const available = !!authority && !!controller;

  async function toggle(id: string) {
    const row = items.find(({ entry }) => entry.key === id);
    if (!row || !available || pending.current || !row.stored) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (project && row.linkedProject) {
        preferences.setProject(row.space, row.linkedProject, !row.checked);
      } else if (row.fact && row.candidate) {
        const tabs = row.savedTabs.map(({ key }) => key);
        const item = row.fact.item;
        const present = linkTab({ tabs }, row.candidate.key, !row.checked).tabs.includes(row.candidate.key);
        await controller.setMembership({ id: row.stored.id, baseRevision: row.stored.revision, item, present },
          { canDispatch: () => authority === controller.captureAuthority() });
        setOverrides((old) => ({ ...old, [id]: present }));
        host.spaces?.onMembershipChanged?.();
      }
    } catch (failure: unknown) {
      console.warn("Library membership failed", failure instanceof Error ? failure.name : "MembershipError");
      setError("Couldn’t change Space membership. Reopen to try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return { query, setQuery, filter, setFilter, error, busy, resource, place, tab, target, project, title, label, result, available, toggle };
}

export function Membership(props: MembershipProps) {
  const { state, preferences, close, show } = props;
  const { query, setQuery, filter, setFilter, error, busy, place, tab, target, project, title, label, result, available, toggle } = useMembership(props);
  return <Sheet title={title} onClose={close} footer={<>
    {target && available && <PageButton onClick={() => show({ kind: "edit", anchor: state.anchor,
      seed: project ? { project: place } : { tab } })}><Plus aria-hidden />New Space</PageButton>}
    <span className="st-lib-page-spacer" /><PageButton variant="primary" onClick={close}>Done</PageButton>
  </>}>
    {label && <Cut className="st-lib-membership-label">{label}</Cut>}
    <p>{project ? "Link the folder as a shortcut. Its sessions stay separate." : "Check a tab to save it. Unchecking leaves the session running."}</p>
    {!target && !project && <Choice label="Show sessions" value={filter} options={filters} onChange={setFilter} />}
    <PickerList label="Search items" placeholder={target ? "Find Spaces…" : project ? "Find projects…" : "Find sessions…"}
      query={query} onQuery={setQuery} onSelect={(id) => void toggle(id)}
      empty={<p className="st-lib-page-empty">No matches</p>}
      items={result.map(({ entry, title, details, row, candidate, checked, fact, stored }) => ({
        id: entry.key,
        label: checked ? `${title}, linked` : title,
        disabled: busy || !available || !stored || (!project && !fact),
        content: <>
          {row ? <PagePlaceMark row={row} appearance={preferences.appearance(row)} />
            : candidate ? <SessionMark row={candidate} /> : <Folder aria-hidden />}
          <Cut>{title}{details && <Cut className="st-lib-page-details">{details}</Cut>}</Cut>
          <span className="st-lib-link-check" data-checked={checked || undefined}>{checked && <Check size={13} aria-hidden />}</span>
        </>,
      }))} />
    {!available && <p role="status">Space membership is unavailable.</p>}
    {error && <p role="alert">{error}</p>}
  </Sheet>;
}
