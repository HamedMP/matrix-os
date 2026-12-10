import { useMemo, useState, type ReactNode } from "react";
import { Bot, Boxes, CalendarClock, Ellipsis, MessageSquare, Plus, Settings, SquareTerminal, Terminal } from "lucide-react";
import { Button } from "../../Button.js";
import { buildSessionTree, type TreeComputer } from "../model/session-tree.js";
import { fleetHealth } from "../model/fleet-health.js";
import { RailButton } from "../shell/Rail.js";
import { Titlebar } from "../shell/Titlebar.js";
import { StudioSidebar } from "../shell/StudioSidebar.js";
import { TabBar, type TabView } from "../shell/TabBar.js";
import { StatusBar } from "../shell/StatusBar.js";
import { FleetStatus } from "../shell/FleetStatus.js";
import { EmptyState } from "../shell/EmptyState.js";
import { PaletteRow } from "../shell/PaletteRow.js";
import { ToastCard } from "../shell/ToastCard.js";
import { Menu } from "../shell/Menu.js";
import { AgentsGlyph } from "../shell/AgentsGlyph.js";
import { FIXTURE_CHATS, FIXTURE_COMPUTERS, manyComputers } from "./fixtures.js";

const always = () => true;

function Board({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="st-gallery-board" aria-label={title}>
      <h3>{title}</h3>
      <p>{note}</p>
      {children}
    </section>
  );
}

function SidebarVariant({ title, computers, signedIn = true }: { title: string; computers: readonly TreeComputer[]; signedIn?: boolean }) {
  const [selection, setSelection] = useState<"all" | string>(computers.length === 1 ? computers[0]!.id : "all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const rows = useMemo(() => buildSessionTree({ computers, selection, collapsed, filter: search, chats: FIXTURE_CHATS }), [computers, selection, collapsed, search]);
  return (
    <div style={{ width: 260, height: 640, display: "flex", flexDirection: "column" }} aria-label={title}>
      <StudioSidebar
        computers={computers}
        rows={rows}
        selection={selection}
        onSelect={setSelection}
        signedIn={signedIn}
        search={search}
        onSearch={setSearch}
        split={0.35}
        onOpen={() => undefined}
        onToggle={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
        onAddComputer={() => undefined}
        onUseThisMac={() => undefined}
        onNew={() => undefined}
        initialHeight={420}
      />
    </div>
  );
}

const TABS: TabView[] = [
  { id: "t1", title: "fix-ci · claude", kind: "terminal", badge: "working", computer: { name: "Main", kind: "matrix", connection: "connected" } },
  { id: "t2", title: "Flaky reconnect test", kind: "chat", badge: "done", computer: { name: "Main", kind: "matrix", connection: "connected" } },
  { id: "t3", title: "docs-sync · opencode", kind: "terminal", badge: "dirty", computer: { name: "This computer", kind: "local", connection: "connected" } },
  { id: "t4", title: "ux-pass · codex", kind: "terminal", badge: "needs-you", computer: { name: "kiki-staging", kind: "matrix", connection: "reconnecting" } },
];

/** Figma 03 shell components (Rail, Titlebar, Sidebar board, Tab bar, Status bar, Menu, Toast, Empty state, Palette row). */
export function ShellGallery() {
  const [activeTab, setActiveTab] = useState("t1");
  const local = FIXTURE_COMPUTERS.filter((c) => c.kind === "local" || c.kind === "ssh");
  return (
    <>
      <Board title="Rail" note="3059:17188 · fixed order; Agents dot only when the inbox count is > 0.">
        <div style={{ display: "flex", gap: 4 }}>
          <RailButton icon={SquareTerminal} label="Studio" active />
          <RailButton icon={Bot} label="Agents" badge />
          <RailButton icon={CalendarClock} label="Schedules" />
          <RailButton icon={Boxes} label="Apps" />
          <RailButton icon={Ellipsis} label="More" />
          <RailButton icon={Settings} label="Settings" />
          <span style={{ display: "inline-flex", alignItems: "center", padding: 8 }}><AgentsGlyph /></span>
        </div>
      </Board>
      <Board title="Titlebar" note="3031:69 signed in · 3107:57202 signed out.">
        <div style={{ width: 300 }}><Titlebar signedIn trafficLights="none" onToggleSidebar={() => undefined} /></div>
        <div style={{ width: 300 }}><Titlebar signedIn={false} trafficLights="none" /></div>
      </Board>
      <Board title="Sidebar board" note="3097:50985 · all computers, one computer, many computers, no computers, signed out.">
        <div className="st-gallery-row" style={{ alignItems: "flex-start" }}>
          <SidebarVariant title="All computers" computers={FIXTURE_COMPUTERS} />
          <SidebarVariant title="One computer" computers={FIXTURE_COMPUTERS.slice(0, 1)} />
          <SidebarVariant title="Many computers" computers={[...FIXTURE_COMPUTERS, ...manyComputers(6)]} />
          <SidebarVariant title="No computers" computers={[]} />
          <SidebarVariant title="Signed out" computers={local} signedIn={false} />
        </div>
      </Board>
      <Board title="Tab bar" note="3097:51103 · badges none, dirty, working, needs-you, done; machine chip on every tab.">
        <div style={{ width: 1100, background: "var(--studio-surface-base)" }}>
          <TabBar tabs={TABS} activeId={activeTab} onActivate={setActiveTab} onClose={() => undefined} onNew={() => undefined} />
        </div>
      </Board>
      <Board title="Status bar" note="3097:50947 · healthy, reconnecting, offline, signed out.">
        {([
          ["healthy", fleetHealth(FIXTURE_COMPUTERS.slice(0, 3).map((c) => ({ ...c, connection: "connected" as const })), true)],
          ["reconnecting", fleetHealth(FIXTURE_COMPUTERS.slice(0, 4), true)],
          ["offline", fleetHealth([{ id: "m", label: "Main computer", connection: "offline" }, { id: "l", label: "This computer", connection: "connected" }], true)],
          ["signed out", fleetHealth(local, false)],
        ] as const).map(([name, health]) => (
          <div key={name} style={{ width: 1100 }} aria-label={`Status bar ${name}`}>
            <StatusBar isFlagOn={always} left={<FleetStatus health={health} branch="fix-ci" onOpenComputers={() => undefined} />} />
          </div>
        ))}
      </Board>
      <Board title="Menu" note="3032:269 · open, place, share, edit, then destructive below a line.">
        <Menu
          label="Session actions"
          trigger={<Button tone="studio" variant="outline" size="sm">Open menu</Button>}
          sections={[
            { id: "open", label: "fix-ci · claude", items: [{ id: "tab", label: "Open in a tab", icon: Terminal, shortcut: "Enter", onSelect: () => undefined }] },
            { id: "place", items: [{ id: "split", label: "Split right", shortcut: "Mod+D", onSelect: () => undefined }] },
            { id: "edit", items: [{ id: "rename", label: "Rename", onSelect: () => undefined }, { id: "copy", label: "Copy address", onSelect: () => undefined }] },
            { id: "destructive", items: [{ id: "close", label: "Close terminal", shortcut: "Mod+W", destructive: true, onSelect: () => undefined }] },
          ]}
        />
      </Board>
      <Board title="Toast" note="3032:319 · needs-you, done, failed, update; Undo for 5 s.">
        <div className="st-gallery-row" style={{ alignItems: "flex-start" }}>
          <ToastCard kind="needs-you" title="fix-ci needs you" body="claude wants to run bun run test -- terminal" actions={[{ label: "Review", primary: true, onClick: () => undefined }, { label: "Dismiss", onClick: () => undefined }]} onDismiss={() => undefined} autoDismissMs={0} />
          <ToastCard kind="done" title="Tab closed" undo={{ onUndo: () => undefined, ms: 3_600_000 }} onDismiss={() => undefined} />
          <ToastCard kind="failed" title="deploy-check failed" body="exit 1 on build-server" onDismiss={() => undefined} />
        </div>
      </Board>
      <Board title="Empty state" note="3032:443 · Nothing open: one line, New chat (primary), New terminal; never a spinner.">
        <EmptyState
          icon={MessageSquare}
          title="Nothing open in matrix-os"
          description="Start a chat or a terminal. Both keep running when you close the tab."
          actions={<>
            <Button tone="studio" variant="primary" size="md"><Plus aria-hidden />New chat</Button>
            <Button tone="studio" variant="outline" size="md"><Terminal aria-hidden />New terminal</Button>
          </>}
        />
      </Board>
      <Board title="Palette row" note="3032:473 · project and computer context; no inner focus ring.">
        <div role="listbox" aria-label="Palette sample" style={{ width: 560 }}>
          <PaletteRow id="p1" icon={Terminal} label="fix-ci · claude" context="matrix-os · Main computer" selected onSelect={() => undefined} />
          <PaletteRow id="p2" icon={MessageSquare} label="Flaky reconnect test" context="matrix-os · Main computer" shortcut="Mod+2" selected={false} onSelect={() => undefined} />
        </div>
      </Board>
    </>
  );
}
