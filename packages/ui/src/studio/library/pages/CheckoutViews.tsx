import { ChevronDown, ChevronRight, Folder, GitBranch, GitFork, MessageSquare, Plus, SquareTerminal, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import type { StudioCheckout, StudioProject } from "@matrix-os/contracts/studio";
import { Button } from "../../../Button.js";
import { Input } from "../../../Input.js";
import { folderDisplayPath } from "../../folder-browser/folder-browser-directory.js";
import { Choice, Cut, Icon, Row, State } from "../ui/index.js";
import { branchError, checkoutStatus, resolveTarget, worktrees, type CheckoutLocation } from "./checkouts.js";
import { computerLabel, pageStatuses, recentFirst, sessionFacts, unique } from "./pageData.js";
import { PageButton, PagePlaceMark, SessionMark } from "./PageControls.js";
import type { LibraryPagesProps, PageLaunchTarget, PlaceRow, ProjectBinding, SessionRow } from "./pageTypes.js";
import { destinationPath } from "./projectOpen.js";
import "./checkout.css";

export interface PageCheckout extends CheckoutLocation {
  branch: string | null;
  base?: string;
  source?: StudioCheckout;
  status: string;
}

export function useProjectCheckouts(source: ProjectBinding | null | undefined) {
  const catalog = source?.host.catalog;
  const id = source?.id;
  const key = catalog && id ? JSON.stringify([catalog.key, id]) : null;
  const [read, setRead] = useState<{ key: string; project?: StudioProject; error?: true }>();
  useEffect(() => {
    if (!key || !catalog || !id || catalog.signal.aborted) return;
    const lifetime = new AbortController();
    const timeout = AbortSignal.timeout(10_000);
    const signal = AbortSignal.any([lifetime.signal, catalog.signal, timeout]);
    void catalog.readProject(id, signal).then((project) => {
      if (!signal.aborted && project.projectId === id) setRead({ key, project });
    }).catch((error: unknown) => {
      if (lifetime.signal.aborted || catalog.signal.aborted) return;
      console.warn("Library project load failed", error instanceof Error ? error.name : "ProjectError");
      setRead({ key, error: true });
    });
    return () => lifetime.abort();
  }, [key, catalog, id]);
  return key && key === read?.key && !catalog?.signal.aborted ? read : undefined;
}

export function checkoutRows(
  project: StudioProject | undefined,
  row: PlaceRow,
  sessions: readonly SessionRow[],
  classify?: LibraryPagesProps["classifyCheckout"],
): PageCheckout[] {
  const paths = new Map<string, PageCheckout>();
  const knownRoot = (location: { computerId: string; path: string }) =>
    row.scope.kind === "project" && location.computerId === row.scope.computerId && !!row.path
      && destinationPath("~", row.path) === destinationPath("~", location.path);
  const key = (computerId: string, path: string) => JSON.stringify([computerId, destinationPath("~", path)]);
  for (const checkout of project?.checkouts ?? []) {
    const { checkoutId: id, computerId, path, git } = checkout;
    paths.set(key(computerId, path), {
      id, computerId, path, source: checkout, branch: git.branch, status: checkoutStatus(git),
      kind: classify?.(checkout) ?? (knownRoot(checkout) ? "root" : "checkout"),
    });
  }
  for (const session of sessions) {
    const { computerId, git } = sessionFacts(session);
    if (!computerId || !git) continue;
    const path = git.checkout.root;
    const id = key(computerId, path);
    const existing = paths.get(id);
    const kind = path === git.checkout.repositoryRoot ? "root" : "worktree";
    paths.set(id, existing ? { ...existing, kind } : {
      id, computerId, path, kind, branch: git.branch, status: "Status unavailable",
    });
  }
  if (row.scope.kind === "project" && row.scope.computerId && row.path) {
    const id = key(row.scope.computerId, row.path);
    if (!paths.has(id)) paths.set(id, {
      id, kind: "root", computerId: row.scope.computerId, path: row.path, branch: null, status: "Status unavailable",
    });
  }
  return [...paths.values()];
}

const locationName = (entry: CheckoutLocation) => entry.kind === "root" ? "Project root" : entry.kind === "worktree" ? "Worktree" : "Checkout";

export interface CheckoutChoice { target?: string; name?: string; base?: string }

function checkoutOptions(locations: readonly PageCheckout[], computerId: string, value: CheckoutChoice, allowNew: boolean) {
  const entries = locations.filter((entry) => entry.computerId === computerId);
  const first = entries.find((entry) => entry.kind === "root") ?? entries[0];
  const target = value.target ?? first?.id ?? "";
  const active = resolveTarget(locations, computerId, target);
  const options = entries.map((entry) => ({ id: entry.id, text: [locationName(entry), entry.branch].filter(Boolean).join(" · ") }));
  const bases = unique(entries.flatMap(({ branch }) => branch ? [branch] : []));
  if (allowNew && bases.length) options.push({ id: "new", text: "New worktree…" });
  return { first, target, active, options, bases };
}

function NewBranchFields({ value, bases, issue, onChange }: {
  value: CheckoutChoice; bases: readonly string[]; issue: string; onChange(value: CheckoutChoice): void;
}) {
  return <div className="st-lib-branch-form">
    <div>
      <label>New branch<Input tone="studio" aria-label="New branch" maxLength={72} value={value.name ?? ""}
        placeholder="feature/sidebar" onChange={(event) => onChange({ ...value, name: event.target.value })} /></label>
      <div className="st-lib-base-branch">From<Choice label="Base branch" value={value.base ?? bases[0] ?? ""}
        options={bases.map((text) => ({ id: text, text }))} onChange={(base) => onChange({ ...value, base })} /></div>
    </div>
    {value.name && issue && <small role="alert">{issue}</small>}
  </div>;
}

export function CheckoutPicker({ locations, computerId, value, onChange, compact = false, locked = false, allowNew = false }: {
  locations: readonly PageCheckout[]; computerId: string; value: CheckoutChoice; onChange(value: CheckoutChoice): void;
  compact?: boolean; locked?: boolean; allowNew?: boolean;
}) {
  const { first, target, active, options, bases } = checkoutOptions(locations, computerId, value, allowNew);
  if (!first) return null;
  return <>
    <div className={compact ? "st-lib-pick-checkout" : "st-lib-page-field"}>
      {!compact && "Working folder"}
      <Choice label="Working folder" disabled={locked} compact={compact} icon={active?.kind === "worktree" ? GitFork : Folder}
        value={target} options={options} onChange={(id) => onChange({ target: id })} />
    </div>
    {target === "new" ? <NewBranchFields value={value} bases={bases} onChange={onChange} issue={branchError(locations, computerId, value.name ?? "")} />
      : !compact && active && <small className="st-lib-checkout-path">{folderDisplayPath(active.path)} · {active.status}</small>}
  </>;
}

export function BranchLink({ row, onClick }: { row: SessionRow; onClick: () => void }) {
  const session = sessionFacts(row);
  if (!session.git?.branch) return null;
  const inTree = session.git.checkout.root !== session.git.checkout.repositoryRoot;
  const Mark = inTree ? GitFork : GitBranch;
  return <PageButton className="st-lib-tree-branch" data-worktree={inTree || undefined} onClick={onClick}
    title={`${session.git.branch} · ${folderDisplayPath(session.git.checkout.root)}`}>
    <Mark aria-hidden /><Cut>{session.git.branch}</Cut>
  </PageButton>;
}

function CheckoutRow({ entry, sessions, offline, start, open }: {
  entry: PageCheckout; sessions: readonly SessionRow[]; offline: boolean;
  start?: (kind: "chat" | "agent" | "terminal") => void; open(row: SessionRow): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const toggle = () => setExpanded(!expanded);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const Mark = entry.kind === "worktree" ? GitFork : Folder;
  const label = entry.branch ?? locationName(entry).toLowerCase();
  return <div className="st-lib-checkout-row">
    <div className="st-lib-checkout-line">
      <PageButton className="st-lib-checkout-key" aria-expanded={expanded} onClick={toggle} title={entry.path}>
        <Chevron aria-hidden /><Mark aria-hidden />
        <Cut><b>{locationName(entry)}</b>{entry.branch && <><GitBranch aria-hidden />{entry.branch}</>}
          <Cut className="st-lib-page-details">{folderDisplayPath(entry.path)}</Cut></Cut>
      </PageButton>
      <span className="st-lib-git-status">{entry.base && <small>from {entry.base}</small>}{offline ? "Offline" : entry.status}</span>
      <PageButton className="st-lib-session-count" onClick={toggle} aria-expanded={expanded}>
        {sessions.length} {sessions.length === 1 ? "session" : "sessions"}
      </PageButton>
      <Icon label={`New chat in ${label}`} icon={MessageSquare} disabled={offline || !start} action={() => start?.("chat")} />
      <Icon label={`New agent in ${label}`} icon={Terminal} disabled={offline || !start} action={() => start?.("agent")} />
      <Icon label={`New terminal in ${label}`} icon={SquareTerminal} disabled={offline || !start} action={() => start?.("terminal")} />
    </div>
    {expanded && <div className="st-lib-checkout-sessions">
      {sessions.map((row) => {
        const session = sessionFacts(row);
        return <Row key={row.key} onClick={() => open(row)}><SessionMark row={row} /><Cut>{session.title}</Cut>
          <small>{pageStatuses[session.status]}</small><State status={pageStatuses[session.status]} /></Row>;
      })}
      {!sessions.length && <p>No sessions yet. Start a chat, agent or terminal here.</p>}
    </div>}
  </div>;
}

export function Checkouts({ row, locations, computers, sessions, compact, loading, onOpen, onCheckouts, onLaunch }: {
  row: PlaceRow; locations: readonly PageCheckout[]; computers: readonly PlaceRow[]; sessions: readonly SessionRow[];
  compact?: boolean; loading?: boolean; onOpen(row: SessionRow): void; onCheckouts(): void; onLaunch?: LibraryPagesProps["onLaunch"];
}) {
  if (!locations.length) return <p className="st-lib-page-empty">{loading ? "Loading checkouts…" : "No checkouts reported."}</p>;
  return <div className={compact ? "st-lib-compact-checkouts" : "st-lib-tree-cards"}>
    {unique(locations.map(({ computerId }) => computerId)).map((computerId) => {
      const computer = computers.find((entry) => entry.scope.id === computerId);
      const entries = locations.filter((entry) => entry.computerId === computerId);
      const root = entries.find((entry) => entry.kind === "root");
      const trees = worktrees(locations, computerId);
      const unknown = entries.some((entry) => entry.kind === "checkout");
      const treeLabel = unknown ? `${entries.length} ${entries.length === 1 ? "checkout" : "checkouts"}`
        : `${trees.length} ${trees.length === 1 ? "worktree" : "worktrees"}`;
      const label = computer ? computerLabel(computer) : "Unavailable computer";
      const online = computer?.computer?.connection === "connected" && !computer.unavailable;
      if (compact) return <Row key={computerId} className="st-lib-resource" onClick={onCheckouts}>
        {computer && <PagePlaceMark row={computer} />}<Cut>{label}<Cut className="st-lib-page-details">{[root?.branch, treeLabel].filter(Boolean).join(" · ")}</Cut></Cut>
        <ChevronRight size={14} aria-hidden />
      </Row>;
      return <section className="st-lib-page-card st-lib-tree-card" key={computerId}>
        <div className="st-lib-page-cap">{computer && <PagePlaceMark row={computer} />}{label}
          <span className="st-lib-page-spacer" />
          <Button tone="studio" size="sm" variant="ghost" disabled={!online || !root?.branch || !onLaunch}
            onClick={() => onLaunch?.("agent", { row, computerId, path: root?.path, checkout: root?.source, newWorktree: true })}>
            <Plus aria-hidden />New worktree
          </Button>
        </div>
        {entries.map((entry) => {
          const scoped = sessions.filter((session) => {
            const facts = sessionFacts(session);
            return facts.computerId === computerId && facts.git
              && destinationPath("~", facts.git.checkout.root) === destinationPath("~", entry.path);
          }).sort(recentFirst);
          const target: PageLaunchTarget = { row, computerId, path: entry.path, checkout: entry.source };
          return <CheckoutRow key={entry.id} entry={entry} sessions={scoped} offline={!online} open={onOpen}
            start={onLaunch ? (kind) => onLaunch(kind, target) : undefined} />;
        })}
      </section>;
    })}
  </div>;
}
