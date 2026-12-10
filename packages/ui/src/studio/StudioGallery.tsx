import { useState, type ReactNode } from "react";
import { Plus, Settings } from "lucide-react";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { STUDIO_STATUS_ICONS, type StudioStatusKind } from "./icon-map.js";
import { AgentMark } from "./primitives/AgentMark.js";
import { AGENT_MARKS, PILL_TONES } from "./primitives/primitive-model.js";
import { IconButton } from "./primitives/IconButton.js";
import { Kbd } from "./primitives/Kbd.js";
import { MachineChip } from "./primitives/MachineChip.js";
import { PageTabs } from "./primitives/PageTab.js";
import { Pill } from "./primitives/Pill.js";
import { SidebarSearch } from "./primitives/SidebarSearch.js";
import { Status } from "./primitives/Status.js";
import { StatusItem } from "./primitives/StatusItem.js";
import { Switch } from "./primitives/Switch.js";
import { TerminalJumpGallery } from "./gallery/TerminalJumpGallery.js";
import { FirstRunTerminalLookGallery } from "./gallery/FirstRunTerminalLookGallery.js";
import { PaneThemeGallery } from "./gallery/PaneThemeGallery.js";
import { SecretFindingGallery } from "./gallery/SecretFindingGallery.js";
import { ShellGallery } from "./gallery/ShellGallery.js";
import { AccountPoolGallery } from "./gallery/AccountPoolGallery.js";
import { ExhaustedAccountsGallery } from "./gallery/ExhaustedAccountsGallery.js";
import { AccountPoolFigmaGallery } from "./gallery/AccountPoolFigmaGallery.js";
import { ConnectAppsGallery, ConnectionExpiredGallery, McpServerFailedGallery } from "./gallery/SettingsConnectGallery.js";
import { BudgetsGallery } from "./gallery/BudgetsGallery.js";
import { ProviderDefaultsGallery } from "./gallery/ProviderDefaultsGallery.js";
import { HarnessCatalogGallery } from "./gallery/HarnessCatalogGallery.js";
import { ProviderComputerGallery } from "./gallery/ProviderComputerGallery.js";
import { ChatWorkGallery } from "./gallery/ChatWorkGallery.js";
import { ArchivedGallery } from "./gallery/ArchivedGallery.js";
import { AccountGallery } from "./gallery/AccountGallery.js";
import { FirstAgentGallery } from "./gallery/FirstAgentGallery.js";
import { TerminalChooserGallery } from "./gallery/TerminalChooserGallery.js";
import { FolderPageGallery } from "./gallery/FolderPageGallery.js";

function Board({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="st-gallery-board" aria-label={title}>
      <h3>{title}</h3>
      <p>{note}</p>
      <div className="st-gallery-row">{children}</div>
    </section>
  );
}

export interface StudioGalleryProps {
  showAgentFixtures?: boolean;
  showTerminalFixtures?: boolean;
  /** Extra boards a host or a later layer appends (shell components, sidebar variants). */
  children?: ReactNode;
}

/**
 * Side-by-side comparison page for Figma 03 Components (`3030:3`). Every primitive variant renders
 * with fixture data, so a reviewer can screenshot it at 1440×900 against the named node.
 */
export function StudioGallery({ children, showAgentFixtures = false, showTerminalFixtures = false }: StudioGalleryProps) {
  const [search, setSearch] = useState("");
  const [on, setOn] = useState(true);
  const [tab, setTab] = useState("schedules");
  return (
    <div className="st-root st-gallery" data-testid="studio-gallery">
      <Board title="Status" note="3030:9 · one glyph per state; working spins, reduced motion shows a ring.">
        {(Object.keys(STUDIO_STATUS_ICONS) as StudioStatusKind[]).map((status) => <Status key={status} status={status} />)}
      </Board>
      <Board title="Pill" note="3030:34 · 18 px, caption medium.">
        {PILL_TONES.map((tone) => <Pill key={tone} tone={tone}>{tone === "needs-you" ? "Needs you" : tone}</Pill>)}
      </Board>
      <Board title="Kbd" note="3030:59 · shortcut hint, 18 px, hairline, muted.">
        <Kbd shortcut="Mod+K" />
        <Kbd shortcut="Mod+Shift+T" />
        <Kbd shortcut="?" raw />
      </Board>
      <Board title="Button" note="3030:65 · primary, secondary, outline, ghost, destructive · sm 24, md 28.">
        {(["primary", "secondary", "outline", "ghost", "destructive"] as const).flatMap((variant) =>
          (["sm", "md"] as const).map((size) => (
            <Button key={`${variant}-${size}`} tone="studio" variant={variant} size={size}>
              {variant === "primary" ? <Plus aria-hidden /> : null}
              Continue
            </Button>
          )),
        )}
        <Button tone="studio" variant="primary" size="md" disabled>Continue</Button>
      </Board>
      <Board title="Icon button" note="3030:129 · sm 24, md 28 · default, hover, active.">
        <IconButton icon={Plus} label="New" />
        <IconButton icon={Plus} label="New (md)" size="md" />
        <IconButton icon={Settings} label="Settings" active />
      </Board>
      <Board title="Input" note="3030:163 · default, focus, error, disabled.">
        <Input tone="studio" placeholder="Type here" aria-label="Default input" />
        <Input tone="studio" defaultValue="Main computer" aria-label="Filled input" />
        <Input tone="studio" defaultValue="bad host" error="Can't reach this host" aria-label="Error input" />
        <Input tone="studio" placeholder="Disabled" disabled aria-label="Disabled input" />
      </Board>
      <Board title="Sidebar search" note="3030:179 · default, focus.">
        <div style={{ width: 236 }}><SidebarSearch value={search} onChange={setSearch} /></div>
      </Board>
      <Board title="Switch" note="3030:199 · on, off.">
        <Switch checked={on} onCheckedChange={setOn} label="Sample switch" />
        <Switch checked={!on} onCheckedChange={(next) => setOn(!next)} label="Sample switch inverse" />
      </Board>
      <Board title="Page tab" note="3030:217 · active, inactive.">
        <PageTabs label="Gallery tabs" value={tab} onChange={setTab} items={[{ id: "schedules", label: "Schedules" }, { id: "runs", label: "Runs" }, { id: "settings", label: "Settings" }]} />
      </Board>
      <Board title="Agent mark" note="3030:251 · 16 px tile: logo for Claude, Codex, OpenCode, Pi, Shell; letter for Hermes, Matrix.">
        {AGENT_MARKS.map((agent) => <AgentMark key={agent} agent={agent} />)}
      </Board>
      <Board title="Machine chip" note="3031:674 · connected, reconnecting, offline.">
        <MachineChip name="Main computer" kind="matrix" connection="connected" />
        <MachineChip name="build-server" kind="ssh" connection="reconnecting" />
        <MachineChip name="kiki-staging" kind="matrix" connection="offline" />
        <MachineChip name="This computer" kind="local" connection="connected" compact />
      </Board>
      <Board title="Status bar item" note="3031:635 · default, ok, warn, error, accent.">
        <StatusItem>Main computer</StatusItem>
        <StatusItem tone="ok">4 computers</StatusItem>
        <StatusItem tone="warn">1 reconnecting</StatusItem>
        <StatusItem tone="error">Main computer offline</StatusItem>
        <StatusItem tone="accent">2 need you</StatusItem>
      </Board>
      <ShellGallery />
      {showTerminalFixtures && <><TerminalJumpGallery /><FirstRunTerminalLookGallery /><PaneThemeGallery /></>}
      {showAgentFixtures && <SecretFindingGallery />}
      <ChatWorkGallery />
      <ArchivedGallery />
      <BudgetsGallery />
      <AccountPoolGallery />
      <AccountPoolFigmaGallery />
      <ConnectAppsGallery />
      <ConnectionExpiredGallery />
      <McpServerFailedGallery />
      <ExhaustedAccountsGallery />
      <AccountGallery />
      <FirstAgentGallery />
      <TerminalChooserGallery />
      <FolderPageGallery />
      <ProviderDefaultsGallery />
      <ProviderComputerGallery />
      <HarnessCatalogGallery />
      {children}
    </div>
  );
}
