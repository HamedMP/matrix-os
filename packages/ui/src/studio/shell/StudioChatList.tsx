import { createContext, useContext, useEffect, useMemo, useState, type FormEvent } from "react";
import { ChevronDown, MessageSquare, History } from "lucide-react";
import { StudioTabRefSchema, studioTabKey, type StudioTabRef } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { Checkbox } from "../../Checkbox.js";
import { Input } from "../../Input.js";
import { HerdrAgentMark } from "../../terminal/HerdrAgentMark.js";
import type { StudioStatusKind } from "../icon-map.js";
import { PageTabs } from "../primitives/PageTab.js";
import { Status } from "../primitives/Status.js";
import { registerTabSurface, tabSurfaces, type TabSurfaceProps } from "../registry/registries.js";
import { studioHost } from "../registry/studio-host.js";
import { Menu } from "./Menu.js";
import { EmptyState } from "./EmptyState.js";
import { StudioInboxActionButtons, type InboxAction } from "./StudioInbox.js";

export const STUDIO_CHAT_LIST_PATH = "__chats__";
const MAX_SELECTION = 100;
const TABS = [
  { id: "all", label: "All" }, { id: "needs-you", label: "Needs you" },
  { id: "working", label: "Working" }, { id: "snoozed", label: "Snoozed" },
  { id: "done", label: "Done" }, { id: "imported", label: "Imported" }, { id: "archive", label: "Archived" },
] as const;
type ListTab = (typeof TABS)[number]["id"];
type ChatRef = Extract<StudioTabRef, { kind: "chat" }>;
type CatalogEntry = { id: string; label: string };
export type StudioChatListScope = { kind: "all" } | { kind: "project"; projectId: string };

export interface StudioChatListRow {
  ref: ChatRef;
  title: string;
  status: StudioStatusKind;
  computerLabel?: string;
  projectLabel?: string;
  detail?: string;
  agent?: string | null;
  age?: string;
}

export interface StudioChatListQuery {
  tab: ListTab;
  search: string;
  computerId?: string;
  cursor?: Readonly<Record<string, string>>;
}

export interface StudioChatListPage {
  rows: readonly StudioChatListRow[];
  /** A producer count for the matched scope, omitted for a partial source or when unknown. */
  total?: number;
  counts?: Partial<Record<ListTab, number>>;
  next?: StudioChatListQuery["cursor"];
  unavailableComputers?: readonly string[];
}

export interface StudioChatListHost {
  /** Replaced when the authorized set or owning session retires. */
  key: string;
  signal: AbortSignal;
  catalog: { projects: readonly CatalogEntry[]; computers: readonly CatalogEntry[] };
  read(scope: StudioChatListScope, query: StudioChatListQuery, signal: AbortSignal): Promise<StudioChatListPage>;
  open(ref: ChatRef): void;
  newChat?: (scope: StudioChatListScope) => void;
  importHistory?: () => void;
  selectionActions?: (refs: readonly ChatRef[], scope: StudioChatListScope) => readonly InboxAction[];
}

export const StudioChatListContext = createContext<StudioChatListHost | null>(null);

export function studioChatListRef(scope: StudioChatListScope): Extract<StudioTabRef, { kind: "builtin" }> {
  return StudioTabRefSchema.parse({
    kind: "builtin", computerId: "local", path: STUDIO_CHAT_LIST_PATH,
    ...(scope.kind === "project" ? { instance: scope.projectId } : {}),
  }) as Extract<StudioTabRef, { kind: "builtin" }>;
}

export function openStudioChatList(scope: StudioChatListScope, projectLabel?: string): void {
  studioHost.host.openTab(studioChatListRef(scope), {
    title: scope.kind === "all" ? "All chats" : projectLabel ? `${projectLabel} · Chats` : "Project chats",
  });
}

type ReadResult = { key: string; page: StudioChatListPage | null };

function useChatListPage(host: StudioChatListHost, scope: StudioChatListScope, query: StudioChatListQuery, active: boolean) {
  const [result, setResult] = useState<ReadResult | null>(null);
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([query, retry]);
  useEffect(() => {
    if (!active || host.signal.aborted) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, host.signal, AbortSignal.timeout(10_000)]);
    const operation = async () => {
      try {
        signal.throwIfAborted();
        const page = await host.read(scope, query, signal);
        signal.throwIfAborted();
        setResult({ key, page });
      } catch (error: unknown) {
        if (controller.signal.aborted || host.signal.aborted) return;
        console.warn("[studio] Chat list unavailable:", error instanceof Error ? error.name : "UnknownError");
        setResult({ key, page: null });
      }
    };
    void operation();
    return () => controller.abort();
  }, [active, host, scope, query, key]);
  return { result: result?.key === key ? result : null, retry: () => setRetry((current) => current + 1) };
}

function ChatListRow({ row, onOpen, checked, onCheck }: {
  row: StudioChatListRow; onOpen: () => void; checked: boolean; onCheck?: () => void;
}) {
  return (
    <li className="st-inbox-item st-chat-list-row">
      {onCheck ? <Checkbox tone="studio" checked={checked} aria-label={`Select ${row.title}`} onCheckedChange={onCheck} /> : null}
      <span className="st-inbox-item-icon" aria-hidden>{row.agent ? <HerdrAgentMark agent={row.agent} size={16} decorative /> : <MessageSquare strokeWidth={1.75} />}</span>
      <div className="st-inbox-item-body">
        <button type="button" className="st-inbox-item-title" onClick={onOpen}>{row.title}</button>
        {row.detail ? <span className="st-inbox-item-sub">{row.detail}</span> : null}
      </div>
      {row.projectLabel ? <span className="st-inbox-item-chip">{row.projectLabel}</span> : null}
      {row.computerLabel ? <span className="st-inbox-item-chip">{row.computerLabel}</span> : null}
      {row.age ? <span className="st-inbox-item-age">{row.age}</span> : null}
      <Status status={row.status} dot />
    </li>
  );
}

function ChatListRows({ host, page, scope, selected, onSelect, onNext }: {
  host: StudioChatListHost; page: StudioChatListPage; scope: StudioChatListScope;
  selected: readonly string[]; onSelect: (key: string) => void; onNext: () => void;
}) {
  const picks = page.rows.filter(({ ref }) => selected.includes(studioTabKey(ref))).map(({ ref }) => ref);
  const actions = picks.length && !host.signal.aborted ? host.selectionActions?.(picks, scope) : null;
  return (
    <>
      {actions ? <div className="st-chat-list-selection">
        <span>{picks.length} selected</span><StudioInboxActionButtons actions={actions.map((action) => ({
          ...action, run: () => { if (!host.signal.aborted) action.run(); },
        }))} />
      </div> : null}
      <div className="st-inbox-card">
        <ul className="st-inbox-list" aria-label="Chats">
          {page.rows.map((row) => {
            const key = studioTabKey(row.ref);
            return <ChatListRow key={key} row={row} checked={selected.includes(key)}
              onCheck={host.selectionActions ? () => onSelect(key) : undefined}
              onOpen={() => { if (!host.signal.aborted) host.open(row.ref); }} />;
          })}
        </ul>
        {page.rows.length === 0 ? <EmptyState icon={MessageSquare} title="No chats found" /> : null}
      </div>
      {page.next ? <Button tone="studio" variant="outline" size="sm" onClick={onNext}>Next page</Button> : null}
    </>
  );
}

function ChatListComputerFilter({ computers, selected, onChange }: {
  computers: readonly CatalogEntry[]; selected: string | undefined; onChange: (id: string | undefined) => void;
}) {
  if (computers.length < 2) return null;
  const label = computers.find(({ id }) => id === selected)?.label ?? "Computer";
  const items = [
    { id: "all", label: "All computers", checked: selected === undefined, onSelect: () => onChange(undefined) },
    ...computers.map((computer) => ({ id: computer.id, label: computer.label, checked: selected === computer.id, onSelect: () => onChange(computer.id) })),
  ];
  return <Menu sections={[{ id: "computers", radio: true, items }]} label="Computer"
    trigger={<Button tone="studio" variant="outline" size="sm" type="button" aria-label={`Computer: ${label}`}>{label}<ChevronDown aria-hidden /></Button>} />;
}

function ChatListView({ host, scope, title, active }: { host: StudioChatListHost; scope: StudioChatListScope; title: string; active: boolean }) {
  const [query, setQuery] = useState<StudioChatListQuery>({ tab: "all", search: "" });
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<readonly string[]>([]);
  const { result, retry } = useChatListPage(host, scope, query, active);
  const page = result?.page;
  const change = (patch: Partial<StudioChatListQuery>) => {
    setSelected([]);
    setQuery((current) => ({ ...current, cursor: undefined, ...patch }));
  };
  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    change({ search: search.trim() });
  };
  return (
    <div className="st-inbox st-chat-list ph-no-capture">
      <header className="st-inbox-header">
        <span className="st-inbox-glyph"><MessageSquare aria-hidden strokeWidth={1.75} /></span>
        <div className="st-inbox-heading">
          <h1 className="st-inbox-title">{title}</h1>
          {page?.total !== undefined ? <p className="st-inbox-subline">{page.total.toLocaleString()} {page.total === 1 ? "chat" : "chats"}</p> : null}
        </div>
        <div className="st-inbox-header-actions">
          {host.importHistory ? <Button tone="studio" variant="outline" size="sm" onClick={host.importHistory}><History aria-hidden />Import history</Button> : null}
          {host.newChat ? <Button tone="studio" size="sm" onClick={() => host.newChat?.(scope)}>New chat</Button> : null}
        </div>
      </header>
      <PageTabs label="Chats" value={query.tab} onChange={(tab) => change({ tab: tab as ListTab })}
        items={TABS.map(({ id, label }) => ({ id, label, badge: page?.counts?.[id]?.toLocaleString() }))} />
      <form className="st-chat-list-filters" onSubmit={submitSearch}>
        <Input tone="studio" type="search" aria-label="Search titles and messages" placeholder="Search titles and messages"
          value={search} maxLength={200} onChange={(event) => {
            setSearch(event.currentTarget.value);
            if (!event.currentTarget.value && query.search) change({ search: "" });
          }} />
        <ChatListComputerFilter computers={host.catalog.computers} selected={query.computerId}
          onChange={(computerId) => change({ computerId })} />
      </form>
      {page?.unavailableComputers?.length ? <p role="status" className="st-inbox-quiet">Some computers are unavailable.</p> : null}
      {page ? <ChatListRows host={host} page={page} scope={scope} selected={selected}
          onSelect={(key) => setSelected((current) => current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key].slice(0, MAX_SELECTION))}
          onNext={() => change({ cursor: page.next })}
        /> : result ? <EmptyState icon={MessageSquare} title="Couldn't load chats"
          actions={<Button tone="studio" size="sm" variant="outline" onClick={retry}>Retry</Button>} />
        : <p className="st-inbox-quiet" role="status">Loading chats…</p>}
    </div>
  );
}

export function StudioChatListSurface({ tabRef, active = true }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioChatListContext);
  const projectId = tabRef?.kind === "builtin" && tabRef.path === STUDIO_CHAT_LIST_PATH ? tabRef.instance : undefined;
  const scope = useMemo<StudioChatListScope>(() => projectId ? { kind: "project", projectId } : { kind: "all" }, [projectId]);
  const project = projectId ? host?.catalog.projects.find((item) => item.id === projectId) : undefined;
  if (!host || host.signal.aborted || (projectId && !project)) {
    return <EmptyState icon={MessageSquare} title="Chats are unavailable on this computer" />;
  }
  return <ChatListView key={JSON.stringify([host.key, projectId])} host={host} scope={scope}
    title={project ? `Chats in ${project.label}` : "All chats"} active={active} />;
}

export function registerStudioChatListSurface(): void {
  const id = `builtin:${STUDIO_CHAT_LIST_PATH}`;
  if (!tabSurfaces.get(id)) registerTabSurface({
    id, kind: "builtin", path: STUDIO_CHAT_LIST_PATH, title: "Chats", icon: MessageSquare, component: StudioChatListSurface,
  });
}
