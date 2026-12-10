import type { ReactNode } from "react";
import { Activity, Brain, CalendarDays, Heart, Home, Link2, Monitor, Network, Plug, Plus, Search, Sparkles } from "lucide-react";
import type { BrainIndexState } from "@matrix-os/contracts/brain";
import type { BrainConnection, BrainFolderState, BrainView } from "./brain-store.js";
import { VaultTree } from "./VaultTree.js";
import { formatAgo } from "./brain-format.js";
import { companyPages, pageNames, type CompanyPage } from "./company/sample-workspace.js";

export interface BrainSidebarProps {
  folders: Readonly<Record<string, BrainFolderState>>;
  expanded: readonly string[];
  selectedPath: string | null;
  computerName: string;
  noteCount: number | null;
  connection: BrainConnection;
  lastSyncAt: string | null;
  nowMs: number;
  creating: boolean;
  index: BrainIndexState | null;
  view: BrainView;
  onSearch(): void;
  onToday(): void;
  onAsk(): void;
  onGraph(): void;
  onPrivacy(): void;
  onMemory?(): void;
  onCompany?(page: CompanyPage): void;
  /** "Meet your brain" (or "Continue") when Her onboarding is available. */
  meet?: { label: string; onOpen(): void };
  onNewNote(): void;
  onToggleFolder(path: string): void;
  onOpenNote(path: string): void;
  onLoadMore(dir: string): void;
  onRetry(dir: string): void;
}

function indexLabel(index: BrainIndexState | null): string {
  if (!index || index.mode === "off") return "";
  const parts = [`Indexed ${index.indexed} ${index.indexed === 1 ? "note" : "notes"}`];
  if (index.mode === "polling") parts.push("Polling (watch limit reached)");
  if (index.limitReached) parts.push("Index limit reached");
  return parts.join(" · ");
}

function syncLabel(connection: BrainConnection, lastSyncAt: string | null, nowMs: number): string {
  if (connection === "offline") return lastSyncAt ? `offline · last synced ${formatAgo(lastSyncAt, nowMs)}` : "offline";
  if (connection === "reconnecting") return "reconnecting…";
  if (connection === "connecting") return "connecting…";
  return lastSyncAt ? `synced ${formatAgo(lastSyncAt, nowMs)}` : "synced";
}

function NavItem({ active, onClick, title, icon, label, kbd }: { active: boolean; onClick(): void; title: string; icon: ReactNode; label: string; kbd?: string }) {
  return (
    <button type="button" className={`mxb-nav${active ? " mxb-nav--active" : ""}`} onClick={onClick}
      aria-current={active ? "page" : undefined} title={title}>
      {icon}
      <span>{label}</span>
      {kbd && <kbd className="mxb-nav__kbd">{kbd}</kbd>}
    </button>
  );
}

export function BrainSidebar(props: BrainSidebarProps) {
  const { computerName, noteCount, connection, lastSyncAt, nowMs } = props;
  const noteLabel = noteCount === null ? "" : ` · ${noteCount} ${noteCount === 1 ? "note" : "notes"}`;
  return (
    <aside className="mxb-sidebar" aria-label="Brain">
      <nav className="mxb-sidebar__nav" aria-label="Brain views">
        <NavItem active={props.view === "search"} onClick={props.onSearch} title="Search your brain (⌘⇧F or /)" icon={<Search size={15} aria-hidden="true" />} label="Search" kbd="/" />
        <NavItem active={props.view === "daily"} onClick={props.onToday} title="Today's daily note" icon={<CalendarDays size={15} aria-hidden="true" />} label="Today" />
        <NavItem active={props.view === "graph"} onClick={props.onGraph} title="How your notes link together" icon={<Network size={15} aria-hidden="true" />} label="Graph" />
        <NavItem active={props.view === "ask"} onClick={props.onAsk} title="Ask your brain" icon={<Sparkles size={15} aria-hidden="true" />} label="Ask" />
        {props.onMemory && <NavItem active={false} onClick={props.onMemory} title="See what Matrix remembers" icon={<Brain size={15} aria-hidden="true" />} label="Memory" />}
        {props.meet && <NavItem active={false} onClick={props.meet.onOpen} title="Tell Matrix about your life" icon={<Heart size={15} aria-hidden="true" />} label={props.meet.label} />}
      </nav>
      <div className="mxb-sidebar__section">
        <span className="mxb-sidebar__label">Vault · ~/brain</span>
        <button type="button" className="mxb-icon-button" onClick={props.onNewNote} disabled={props.creating} aria-label="New note" title="New note">
          <Plus size={15} aria-hidden="true" />
        </button>
      </div>
      <VaultTree folders={props.folders} expanded={props.expanded} selectedPath={props.selectedPath}
        onToggleFolder={props.onToggleFolder} onOpenNote={props.onOpenNote} onLoadMore={props.onLoadMore} onRetry={props.onRetry} />
      {props.onCompany && <div className="mxc-nav-group"><div className="mxb-sidebar__section">Company brain · Northwind sample</div>
        {companyPages.map((page, index) => {
          const Icon = [Home, Sparkles, Plug, Link2, Activity][index]!;
          return <NavItem key={page} active={props.view === page} onClick={() => props.onCompany?.(page)} title={pageNames[page]} icon={<Icon size={15} />} label={pageNames[page]} />;
        })}</div>}
      <footer className={`mxb-sidebar__footer mxb-sidebar__footer--${connection}`} role="status">
        <span className="mxb-sidebar__footer-line">
          <Monitor size={13} aria-hidden="true" />
          <span>{computerName}{noteLabel} · {syncLabel(connection, lastSyncAt, nowMs)}</span>
        </span>
        {indexLabel(props.index) && (
          <span className={`mxb-sidebar__footer-line${props.index?.mode === "polling" || props.index?.limitReached ? " mxb-sidebar__footer-line--warn" : ""}`}>
            {indexLabel(props.index)}
          </span>
        )}
        <button type="button" className="mxb-sidebar__footer-link" onClick={props.onPrivacy} aria-current={props.view === "privacy" ? "page" : undefined}>
          Processing on your computer
        </button>
      </footer>
    </aside>
  );
}
