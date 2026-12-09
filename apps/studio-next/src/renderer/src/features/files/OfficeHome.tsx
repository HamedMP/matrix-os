import type { OfficeHomeItem, OfficeHomeListResponse, OfficeHomeView, OfficeSource } from "@matrix-os/contracts/office-home";
import {
  Building2, FileText, FolderOpen, History, House, LayoutGrid, Laptop, Paperclip, Pin, PinOff, Play, Plus, Sparkles, Trash2, Users, X,
} from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  Button, ChipButton, DocThumb, EmptyState, ErrorBanner, FileCard, Menu, MenuItem, MenuSeparator, NavRow, Overline, OutlineRow,
  PageTabs, Pill, Spinner,
} from "@matrix-os/studio-ui";
import type { SurfaceProps } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { officeApi } from "./api";
import googleDrive from "./assets/google-drive.svg";
import rabbit from "./assets/rabbit.png";
import { FIXTURE_SHEET_PILLS, officeFixture } from "./office-fixture";
import { relativeTime, type OfficeApp } from "./model";
import { openAppTab, openChatAbout, openChatDraft, openFilesTab } from "./open";

type Nav = "home" | "recent" | "pinned" | "shared" | "org" | "templates" | "trash";
type Tabbed = "recent" | "shared" | "org";

const COPY = {
  docs: {
    title: "Docs", icon: FileText, noun: "document", newLabel: "New document", ext: ".docx",
    ask: "Ask a rabbit (e.g. “Draft Northwind NDA from template”)",
    suggestions: ["Turn last week’s notes into a memo", "Redline the Acme MSA", "Write an offer letter for Ana"],
    templates: ["Blank", "NDA", "Proposal", "Meeting notes", "Offer letter", "Memo"],
    empty: { title: "No documents yet", body: "Start blank, use a template, or open .docx.", second: "Templates" },
  },
  sheets: {
    title: "Sheets", icon: LayoutGrid, noun: "workbook", newLabel: "New workbook", ext: ".xlsx",
    ask: "Ask a rabbit (e.g. “12-month cash flow from model.xlsx”)",
    suggestions: ["Import last month’s Stripe payouts", "Make a hiring plan for 2027", "Clean up Expenses.csv"],
    templates: ["Blank", "Budget", "Cash flow", "Hiring plan", "Invoice", "Tracker"],
    empty: { title: "No workbooks yet", body: "Start blank, import CSV, or open .xlsx.", second: "Import CSV" },
  },
} as const;

const SOURCES: ReadonlyArray<{ id: OfficeSource; label: string; icon?: typeof Laptop }> = [
  { id: "this_computer", label: "This computer", icon: Laptop },
  { id: "matrix_home", label: "Matrix home", icon: House },
  { id: "drive", label: "Drive" },
  { id: "org_drive", label: "Org drive", icon: Building2 },
];

type Load = { status: "loading" } | { status: "ready"; data: OfficeHomeListResponse } | { status: "error" };

function useOfficeList(app: OfficeApp, view: OfficeHomeView, source: OfficeSource | null, reload: number): Load {
  const [state, setState] = useState<Load>({ status: "loading" });
  useEffect(() => {
    let live = true;
    if (fixtureActive("figma")) { setState({ status: "ready", data: officeFixture(app, view) }); return; }
    setState((previous) => (previous.status === "ready" ? previous : { status: "loading" }));
    officeApi.list(app, view, source ?? undefined).then(
      (data) => { if (live) setState({ status: "ready", data }); },
      (error: unknown) => {
        if (!live) return;
        console.warn("[office] list failed", view, error instanceof Error ? error.name : "UnknownError");
        setState({ status: "error" });
      },
    );
    return () => { live = false; };
  }, [app, view, source, reload]);
  return state;
}

/**
 * Docs and Sheets homes (Figma 73 · H.1 3166:134394, H.2 3166:134864; empty H.5 3166:136426):
 * ask a rabbit, continue where you left off, pinned, recent by source, templates. Real rows from
 * the Office home REST routes; opening a file embeds the Docs or Sheets app.
 */
export function OfficeHomeSurface({ tab }: SurfaceProps) {
  const app: OfficeApp = tab.params.app === "sheets" ? "sheets" : "docs";
  const slot = tab.computer ?? "primary";
  const copy = COPY[app];
  const [nav, setNav] = useState<Nav>("home");
  const [tabbed, setTabbed] = useState<Tabbed>("recent");
  const [source, setSource] = useState<OfficeSource | null>(null);
  const [reload, setReload] = useState(0);
  const [ask, setAsk] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; item: OfficeHomeItem } | null>(null);
  const menuAnchor = useRef<HTMLSpanElement>(null);

  const listView: OfficeHomeView = nav === "home" ? tabbed : nav === "pinned" ? "pinned" : nav === "shared" ? "shared" : nav === "org" ? "org" : nav === "trash" ? "trash" : "recent";
  const main = useOfficeList(app, listView, nav === "home" || nav === "recent" ? source : null, reload);
  const recent = useOfficeList(app, "recent", null, reload);
  const pinned = useOfficeList(app, "pinned", null, reload);
  const counts = recent.status === "ready" ? recent.data.counts : null;
  const continueItem = recent.status === "ready" ? recent.data.items.find((item) => item.state === "ok") ?? null : null;
  const empty = recent.status === "ready" && pinned.status === "ready" && recent.data.items.length === 0 && pinned.data.items.length === 0 && !counts?.shared && !counts?.org;

  const open = (item: OfficeHomeItem) => {
    if (!fixtureActive("figma")) void officeApi.touch(app, item.path).catch((error: unknown) => console.warn("[office] touch failed", error instanceof Error ? error.name : "UnknownError"));
    openAppTab(app, slot, item.path);
  };
  const newFile = (template?: string) => openAppTab(app, slot, undefined, template ?? "blank");
  const askRef = useRef<HTMLInputElement>(null);
  const draft = (text: string) => {
    const prompt = text.trim();
    if (!prompt) { askRef.current?.focus(); return; }
    openChatDraft(slot, `${prompt} (${copy.title})`);
    setAsk("");
  };
  const togglePin = async (item: OfficeHomeItem) => {
    try { await officeApi.pin(app, item.id, !item.pinnedAt, item.revision); setReload((value) => value + 1); }
    catch (error: unknown) {
      console.warn("[office] pin failed", error instanceof Error ? error.name : "UnknownError");
      notify({ tone: "error", title: item.pinnedAt ? "Couldn’t unpin" : "Couldn’t pin", body: "Try again in a moment." });
    }
  };
  const removeFromHome = async (item: OfficeHomeItem) => {
    try { await officeApi.remove(app, item.id, item.revision); setReload((value) => value + 1); notify({ tone: "info", title: `Removed “${item.name}” from ${copy.title}`, body: "The file itself stays." }); }
    catch (error: unknown) {
      console.warn("[office] remove failed", error instanceof Error ? error.name : "UnknownError");
      notify({ tone: "error", title: "Couldn’t remove it", body: "Try again in a moment." });
    }
  };
  const onMenu = (event: MouseEvent, item: OfficeHomeItem) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, item });
  };

  const header = (
    <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border-default px-4">
      <copy.icon size={16} strokeWidth={1.33} absoluteStrokeWidth aria-hidden className="text-text-primary" />
      <span className="type-body-strong text-text-primary">{copy.title}</span>
      <span className="flex-1" />
      <Button size="sm" variant="outline" icon={FolderOpen} onClick={() => openFilesTab(slot)}>Open…</Button>
      <Button size="sm" variant="accent" icon={Plus} onClick={() => newFile()}>{copy.newLabel}</Button>
    </div>
  );

  if (empty) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6">
          <span className="flex size-[60px] items-center justify-center rounded-full bg-surface-sunken text-text-primary"><copy.icon size={24} strokeWidth={1.33} absoluteStrokeWidth aria-hidden /></span>
          <h2 className="type-title m-0 text-text-primary">{copy.empty.title}</h2>
          <p className="type-small m-0 text-text-muted">{copy.empty.body}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="accent" icon={Plus} onClick={() => newFile()}>{copy.newLabel}</Button>
            <Button size="sm" variant="outline" onClick={() => (app === "docs" ? setNav("templates") : openFilesTab(slot))}>{copy.empty.second}</Button>
          </div>
          <ChipButton className="mt-2 h-10 px-3" lead={<img src={rabbit} alt="" className="size-6" />} label="or ask a rabbit to start one" onClick={() => openChatDraft(slot, `Start a ${copy.noun} for me`)} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      <div className="flex min-h-0 flex-1">
        <nav aria-label={`${copy.title} home`} className="flex w-[220px] shrink-0 flex-col gap-0.5 border-r border-border-default bg-surface-sunken px-2.5 py-3.5">
          <NavRow size="md" label="Home" icon={House} selected={nav === "home"} onClick={() => setNav("home")} />
          <NavRow size="md" label="Recent" icon={History} selected={nav === "recent"} onClick={() => setNav("recent")} />
          <NavRow size="md" label="Pinned" icon={Paperclip} selected={nav === "pinned"} onClick={() => setNav("pinned")} trail={<Count value={counts?.pinned} />} />
          <NavRow size="md" label="Shared with me" icon={Users} selected={nav === "shared"} onClick={() => setNav("shared")} trail={<Count value={counts?.shared} />} />
          <NavRow size="md" label="Org" icon={Building2} selected={nav === "org"} onClick={() => setNav("org")} trail={<Count value={counts?.org} />} />
          <NavRow size="md" label="Templates" icon={LayoutGrid} selected={nav === "templates"} onClick={() => setNav("templates")} />
          <NavRow size="md" label="Trash" icon={Trash2} selected={nav === "trash"} onClick={() => setNav("trash")} />
        </nav>

        <main className="flex min-w-0 flex-1 flex-col gap-[22px] overflow-y-auto px-8 py-6">
          {nav === "home" ? (
            <>
              {/* Ask a rabbit */}
              <form
                onSubmit={(event) => { event.preventDefault(); draft(ask); }}
                className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-border-default bg-surface-base p-4 shadow-[var(--shadow-card)]"
              >
                <div className="flex items-center gap-2.5">
                  <img src={rabbit} alt="" className="size-8 shrink-0" />
                  <input
                    ref={askRef}
                    aria-label="Ask a rabbit"
                    value={ask}
                    onChange={(event) => setAsk(event.target.value)}
                    placeholder={copy.ask}
                    className="type-chat min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-muted"
                  />
                  <Button type="submit" size="sm" variant="accent" icon={Sparkles}>Draft it</Button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {copy.suggestions.map((suggestion) => <ChipButton key={suggestion} icon={Sparkles} label={suggestion} onClick={() => draft(suggestion)} />)}
                </div>
              </form>

              {/* Continue + Pinned */}
              <div className="flex shrink-0 items-start gap-4">
                <div className="flex min-w-0 flex-1 gap-4 rounded-xl border border-border-default bg-surface-base p-4">
                  {continueItem ? (
                    <>
                      <button type="button" aria-label={`Open ${continueItem.name}`} onClick={() => open(continueItem)} className="w-[220px] shrink-0 rounded-lg">
                        <DocThumb kind={app === "docs" ? "doc" : "sheet"} size="lg" />
                      </button>
                      <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
                        <Overline>Continue where you left off</Overline>
                        <span className="type-title max-w-full truncate text-text-primary">{continueItem.name}</span>
                        <span className="type-small max-w-full truncate text-text-muted">
                          {[`Edited ${relativeTime(continueItem.lastEditedAt ?? continueItem.lastOpenedAt).replace(/^(\d+)h ago$/, "$1 h ago")} in ${continueItem.sourceLabel}`, continueItem.anchor?.label].filter(Boolean).join(" · ")}
                        </span>
                        <ContinuePills app={app} item={continueItem} />
                        <div className="flex gap-2">
                          <Button size="sm" variant="accent" icon={Play} onClick={() => open(continueItem)}>Resume</Button>
                          <Button size="sm" variant="ghost" icon={Sparkles} onClick={() => openChatAbout(slot, continueItem.path)}>Open the Assistant</Button>
                        </div>
                      </div>
                    </>
                  ) : recent.status === "loading" ? <Spinner size={14} /> : (
                    <span className="type-small text-text-muted">Open a {copy.noun} and it shows up here.</span>
                  )}
                </div>
                <div className="flex w-[300px] shrink-0 flex-col gap-2">
                  <span className="type-heading text-text-primary">Pinned</span>
                  {pinned.status === "ready" && pinned.data.items.length === 0 ? <span className="type-small text-text-muted">Right-click a {copy.noun} to pin it.</span> : null}
                  {pinned.status === "ready" ? pinned.data.items.slice(0, 5).map((item) => (
                    <OutlineRow key={item.id} icon={Paperclip} label={item.name} meta={relativeTime(item.lastOpenedAt)} onClick={() => open(item)} onContextMenu={(event) => onMenu(event, item)} />
                  )) : null}
                </div>
              </div>

              {/* Recent */}
              <section aria-label="Recent" className="flex shrink-0 flex-col gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="type-heading text-text-primary">Recent</span>
                  <span className="flex-1" />
                  <PageTabs<Tabbed> label="Show" value={tabbed} onChange={setTabbed} tabs={[{ value: "recent", label: "Recent" }, { value: "shared", label: "Shared with me" }, { value: "org", label: "Org" }]} />
                  <span className="type-small ml-2 text-text-muted">Sources</span>
                  {SOURCES.map((entry) => (
                    <ChipButton
                      key={entry.id}
                      weight="medium"
                      {...(entry.icon ? { icon: entry.icon } : { lead: <img src={googleDrive} alt="" className="size-3" /> })}
                      label={entry.label}
                      selected={source === entry.id}
                      onClick={() => setSource((current) => (current === entry.id ? null : entry.id))}
                    />
                  ))}
                </div>
                <Cards load={main} app={app} onOpen={open} onMenu={onMenu} emptyText={source ? "Nothing from this source yet." : tabbed === "recent" ? `No recent ${copy.noun}s.` : "Nothing here yet."} />
              </section>

              <Templates app={app} names={copy.templates} onPick={newFile} onAll={() => setNav("templates")} />
            </>
          ) : nav === "templates" ? (
            <Templates app={app} names={copy.templates} onPick={newFile} />
          ) : (
            <section aria-label={nav} className="flex flex-col gap-2.5">
              <span className="type-heading text-text-primary">{nav === "recent" ? "Recent" : nav === "pinned" ? "Pinned" : nav === "shared" ? "Shared with me" : nav === "org" ? "Org" : "Trash"}</span>
              <Cards load={main} app={app} onOpen={open} onMenu={onMenu} wrap emptyText={nav === "trash" ? `Removed ${copy.noun}s wait here for a while.` : nav === "pinned" ? `Right-click a ${copy.noun} to pin it.` : "Nothing here yet."} />
            </section>
          )}
        </main>
      </div>

      <span ref={menuAnchor} aria-hidden className="pointer-events-none fixed size-0" style={menu ? { left: menu.x, top: menu.y - 4 } : { left: 0, top: 0 }} />
      <Menu anchor={menuAnchor} open={menu !== null} onClose={() => setMenu(null)} label={`${copy.title} file actions`} width={220}>
        <MenuItem icon={FolderOpen} onSelect={() => { const item = menu!.item; setMenu(null); open(item); }}>Open</MenuItem>
        <MenuItem icon={Sparkles} onSelect={() => { const item = menu!.item; setMenu(null); openChatAbout(slot, item.path); }}>Ask the Assistant</MenuItem>
        <MenuSeparator />
        <MenuItem icon={menu?.item.pinnedAt ? PinOff : Pin} onSelect={() => { const item = menu!.item; setMenu(null); void togglePin(item); }}>{menu?.item.pinnedAt ? "Unpin" : "Pin"}</MenuItem>
        <MenuItem icon={X} onSelect={() => { const item = menu!.item; setMenu(null); void removeFromHome(item); }}>Remove from {copy.title}</MenuItem>
      </Menu>
    </div>
  );
}

function Count({ value }: { value: number | null | undefined }) {
  return value ? <span className="type-caption text-text-muted">{value}</span> : null;
}

function ContinuePills({ app, item }: { app: OfficeApp; item: OfficeHomeItem }) {
  const pills: Array<{ label: string; tone: "info" | "done" }> = [];
  if (app === "docs") {
    if (item.revisionCount) pills.push({ label: `${item.revisionCount} revision${item.revisionCount === 1 ? "" : "s"}`, tone: "info" });
    if (item.trackChanges) pills.push({ label: "Track changes on", tone: "done" });
  } else if (fixtureActive("figma")) {
    pills.push({ label: FIXTURE_SHEET_PILLS[0], tone: "info" }, { label: FIXTURE_SHEET_PILLS[1], tone: "info" });
  }
  if (pills.length === 0) return null;
  return (
    <div className="flex gap-1.5">
      {pills.map((pill, index) => <Pill key={pill.label} tone={app === "sheets" && index === 0 ? "neutral" : pill.tone}>{pill.label}</Pill>)}
    </div>
  );
}

function Cards({ load, app, onOpen, onMenu, emptyText, wrap = false }: {
  load: Load;
  app: OfficeApp;
  onOpen(item: OfficeHomeItem): void;
  onMenu(event: MouseEvent, item: OfficeHomeItem): void;
  emptyText: string;
  wrap?: boolean;
}) {
  if (load.status === "loading") return <Spinner size={14} />;
  if (load.status === "error") return <ErrorBanner message="This list could not load. Try again." />;
  if (load.data.items.length === 0) return <EmptyState icon={app === "docs" ? FileText : LayoutGrid} title="Nothing here" description={emptyText} />;
  return (
    <div className={`flex gap-3 ${wrap ? "flex-wrap" : "overflow-hidden"}`}>
      {load.data.items.map((item) => (
        <FileCard
          key={item.id}
          kind={app === "docs" ? "doc" : "sheet"}
          name={item.name}
          meta={`${item.sourceLabel} · ${relativeTime(item.lastOpenedAt)}`}
          className={item.state === "missing" ? "opacity-60" : undefined}
          title={item.state === "missing" ? "This file was moved or deleted" : item.path}
          onClick={() => onOpen(item)}
          onContextMenu={(event) => onMenu(event, item)}
        />
      ))}
    </div>
  );
}

function Templates({ app, names, onPick, onAll }: { app: OfficeApp; names: readonly string[]; onPick(template: string): void; onAll?: () => void }) {
  return (
    <section aria-label="Start from a template" className="flex shrink-0 flex-col gap-2.5">
      <div className="flex items-center">
        <span className="type-heading text-text-primary">Start from a template</span>
        <span className="flex-1" />
        {onAll ? <Button size="sm" variant="ghost" icon={LayoutGrid} onClick={onAll}>All templates</Button> : null}
      </div>
      <div className="flex flex-wrap gap-3">
        {names.map((name) => (
          <button key={name} type="button" onClick={() => onPick(name.toLowerCase().replace(/\s+/g, "-"))} className="flex w-[150px] flex-col gap-1.5 rounded-lg border border-border-default bg-surface-base p-1.5 text-left hover:border-border-strong">
            <DocThumb kind={app === "docs" ? "doc" : "sheet"} size="sm" />
            <span className="type-small-medium truncate px-0.5 text-text-primary">{name}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
