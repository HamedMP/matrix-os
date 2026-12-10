import { Bot, Brain, Cpu, File, FolderTree, GitBranch, Layers, ListFilter, Lock, Mic, Monitor, Plus, Settings, ShieldCheck, Terminal } from "lucide-react";
import { useRef, useState } from "react";
import { Button, IconButton } from "../components/button";
import { Pill } from "../components/badges";
import { SettingsCard, SettingsRow, StatTile, TemplateCard, TerminalCard } from "../components/cards";
import { ChoiceTile, QuotaBar, RadioRow, Swatch } from "../components/settings";
import { CapBar, SegmentBar, TrendChart } from "../components/charts";
import { Approval, Composer, ComposerContext, DiffCard, MessageAssistant, MessageUser, ModelTrigger, ToolCallRow, WorkLog } from "../components/chat";
import { PaneHeader, RailButton, StatusBarItem, Tab, TabComputerChip } from "../components/chrome";
import { Select, Switch } from "../components/form";
import { AgentMark, Avatar, ComputerMark, MachineChip } from "../components/identity";
import { ModelMenu } from "../components/model-menu";
import { PaletteRow, ProjectRow, SectionHeader, SessionRow, SettingsNavItem, SidebarItem } from "../components/rows";
import { AppRow, EvidenceChip, IntegrationChip, PermissionRow, Step } from "../components/store";
import { VirtualList } from "../components/virtual-list";
import type { AgentStatus } from "../components/status";
import { SwarmIcon } from "../foundations/icons";
import { Board, Row } from "./Board";
import { FilesBoards } from "./FilesBoards";

const STATUSES = ["working", "needs-you", "done", "failed", "idle", "offline"] as const;
const META: Record<(typeof STATUSES)[number], string | undefined> = { working: "2m", "needs-you": undefined, done: undefined, failed: "exit 1", idle: "1h", offline: undefined };

const VIRTUAL_STATUSES: readonly AgentStatus[] = ["working", "idle", "done", "needs-you", "idle", "failed"];
const VIRTUAL_SAMPLE = Array.from({ length: 300 }, (_, index) => ({
  id: `t${index}`,
  title: `terminal-${index + 1} · ${index % 3 === 0 ? "claude" : index % 3 === 1 ? "codex" : "shell"}`,
  status: VIRTUAL_STATUSES[index % VIRTUAL_STATUSES.length]!,
  meta: `${(index % 59) + 1}m`,
}));

export function Composites({ notify }: { notify(message: string): void }) {
  const [selectedSession, setSelectedSession] = useState("working");
  const [activeTab, setActiveTab] = useState(0);
  const [ask, setAsk] = useState(true);
  const [rail, setRail] = useState("studio");
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [model, setModel] = useState("opus-5");
  const [effort, setEffort] = useState<"low" | "medium" | "high">("high");
  const [menuOpen, setMenuOpen] = useState(false);
  const modelAnchor = useRef<HTMLButtonElement>(null);
  const modelLabel = model === "sonnet-5" ? "Sonnet 5" : model === "glm" ? "GLM 5.3 Flash" : model === "kimi" ? "Kimi K3" : "Opus 5";
  return (
    <div className="grid grid-cols-3 gap-6">
      <Board title="Rail button" node="3031:66" note="40px rail, 32px targets. Active = selected fill + primary icon. Dot badge = something needs you." surface="chrome">
        <Row className="gap-1">
          {[["studio", Layers], ["agents", SwarmIcon], ["brain", Brain], ["settings", Settings]].map(([id, icon]) => (
            <RailButton key={id as string} icon={icon as typeof Layers} label={id as string} active={rail === id} badge={id === "agents"} onClick={() => setRail(id as string)} />
          ))}
        </Row>
      </Board>
      <Board title="Section header · Project row" node="3031:119" note="Sidebar group label (12 medium, muted) with count and quiet actions. One row per project; letter tile keeps scan speed without logos." surface="chrome">
        <div className="w-[244px]">
          <SectionHeader label="Projects" count={4} actions={<><IconButton icon={ListFilter} label="Filter" /><IconButton icon={Plus} label="New project" /></>} />
          <ProjectRow name="matrix-os" meta="main" onClick={() => notify("matrix-os")} />
          <ProjectRow name="matrix-os" meta="main" selected />
        </div>
      </Board>
      <Board title="Settings nav item" node="3032:518" note="30px rows in the settings sidebar. Selected = soft fill. Optional tag (BETA, NEW)." surface="chrome">
        <div className="w-[244px]">
          <SettingsNavItem icon={SwarmIcon} label="Agents & providers" />
          <SettingsNavItem icon={SwarmIcon} label="Agents & providers" selected />
          <SettingsNavItem icon={Monitor} label="Computers" tag="NEW" />
        </div>
      </Board>
      <Board title="Session row" node="3031:316" note="Terminal tab or chat under a project. 28px. Status lane first so attention scans down one column. Needs you / Failed tint the meta." surface="chrome" className="col-span-2">
        <div className="grid w-full grid-cols-3 gap-x-4">
          {STATUSES.map((status) => (
            <SessionRow key={status} title="fix-ci · claude" status={status} meta={META[status]} selected={selectedSession === status} onClick={() => setSelectedSession(status)} />
          ))}
        </div>
      </Board>
      <Board title="Sidebar item" node="3179:121531" note="Rows in the Apps, Rabbits and Brain sidebars. Default, hover, selected. Lead swaps to an icon, app icon or flat rabbit." surface="chrome">
        <div className="w-[244px]">
          <SidebarItem icon={File} label="Item" meta="2m" />
          <SidebarItem icon={File} label="Item" meta="2m" level={2} selected />
          <SidebarItem icon={File} label="Item" sub="Role · computer" meta="2m" pill={<Pill>Admin</Pill>} />
        </div>
      </Board>
      <Board title="Tab" node="3031:632" note="28px pill tabs on the base surface. Active = soft fill. Badge shows unsaved (dirty) or agent status; close appears on active/hover." className="col-span-2">
        <Row className="gap-1">
          {(["none", "dirty", "working", "needs-you", "done"] as const).map((badge, index) => (
            <Tab
              key={badge}
              label="fix-ci · claude"
              badge={badge}
              active={activeTab === index}
              onSelect={() => setActiveTab(index)}
              onClose={() => notify(`close ${badge}`)}
              computer={index % 2 === 0 ? <TabComputerChip name="Main" icon={Monitor} /> : <ComputerMark identity={{ emoji: "🐙", color: "cyan" }} />}
            />
          ))}
        </Row>
      </Board>
      <Board title="Status bar item" node="3031:671" note="24px segments, 11px. Left: computer + connection. Right: agents, ports, usage, palette hint." surface="chrome">
        <Row className="gap-1">
          {(["default", "ok", "warn", "error", "accent"] as const).map((tone) => (
            <StatusBarItem key={tone} icon={Monitor} label="Main computer" tone={tone} onClick={() => notify(tone)} />
          ))}
        </Row>
      </Board>
      <Board title="Terminal pane header" node="3034:888" note="Each split pane has its own 30px header: status, harness, name (mono), cwd · branch, machine, then split right / split down / zoom / close. Unfocused panes recede." className="col-span-3">
        <div className="overflow-hidden rounded-lg border border-border-default">
          {[true, false].map((focused) => (
            <PaneHeader
              key={String(focused)}
              title="fix-ci"
              path="~/matrix-os · fix-ci"
              status="working"
              mark={<AgentMark agent="claude" />}
              machine={<MachineChip name="Main computer" />}
              focused={focused}
              onSplitRight={() => notify("split right")}
              onSplitDown={() => notify("split down")}
              onZoom={() => notify("zoom")}
              onClose={() => notify("close pane")}
            />
          ))}
        </div>
      </Board>
      <Board title="Terminal card" node="3031:478" note="Rich card (Agents feed, card density). Line 3 is the last meaningful output line, mono, one line." surface="chrome" className="col-span-2">
        <div className="grid grid-cols-3 gap-2">
          {STATUSES.map((status) => (
            <TerminalCard
              key={status}
              title="fix-ci"
              status={status}
              meta={status === "needs-you" ? "Needs you" : "2m"}
              mark={<AgentMark agent="claude" />}
              where="claude · Main computer"
              lastLine={status === "needs-you" ? "? Allow bun run test -- terminal" : status === "failed" ? "✗ 2 tests failed in terminal" : "› Running 214 tests…"}
              onSelect={() => notify(status)}
            />
          ))}
          <TerminalCard title="fix-ci" status="done" meta="2m" mark={<AgentMark agent="claude" />} where="claude · Main computer" lastLine="✓ result waiting for parent" unread />
        </div>
      </Board>
      <Board title="Virtual list" node="code-only" note="Long lists (156+ terminals): renders only the rows in view. Fixed or per-row heights; under 80 rows it renders all.">
        <VirtualList
          className="h-[196px] w-[260px]"
          label="300 terminals"
          items={VIRTUAL_SAMPLE}
          rowHeight={28}
          getKey={(item) => item.id}
          renderRow={(item) => <SessionRow title={item.title} status={item.status} meta={item.meta} />}
        />
      </Board>
      <Board title="Palette row" node="3032:492" note="⌘K rows: 32px, icon, label, context (muted), shortcut. Highlight follows keyboard.">
        <div role="listbox" aria-label="Palette sample">
          <PaletteRow icon={Terminal} label="fix-ci · claude" context="matrix-os · Main computer" onSelect={() => notify("palette")} />
          <PaletteRow icon={Terminal} label="fix-ci · claude" context="matrix-os · Main computer" highlighted onSelect={() => notify("palette")} />
          <PaletteRow icon={Terminal} label="New terminal" context="in matrix-os" keys="⌘T" onSelect={() => notify("palette")} />
        </div>
      </Board>
      <Board title="Settings row" node="3032:559" note="Inside a grouped card (radius 12, hairline). Title 13 medium, description 12 muted, control right-aligned." className="col-span-2">
        <SettingsCard title="Terminals" description="How terminals start and close.">
          <SettingsRow title="Ask before closing a running terminal" description="Stops the agent or command that is still running." control={<Switch checked={ask} onChange={setAsk} label="Ask before closing a running terminal" />} />
          <SettingsRow title="New terminals open" description="Where ⌘T puts the new tab." control={<Select label="New terminals open" value="recent" onChange={() => notify("select")} options={[{ value: "recent", label: "Most recent" }, { value: "project", label: "In the project" }]} />} />
          <SettingsRow title="Working folder" description="Where agents start." value="Folder per project" onOpen={() => notify("open folder setting")} />
          <SettingsRow title="Saved logins" description="Accounts this computer can use." control={<Button size="sm" variant="outline">Manage</Button>} />
        </SettingsCard>
      </Board>
      <Board title="Template card · Stat tile" node="3032:567" note="Starting points for schedules and rabbits. Overline category, title, one-line description.">
        <TemplateCard category="Repo health" title="Weekday repo audit" description="Check dependencies, failing tests and risky open changes each weekday." onSelect={() => notify("template")} />
        <StatTile label="Interviews" value="42" sub="of 60 invited" />
      </Board>
      <Board title="Messages · Tool call" node="3034:637" note="User: right-aligned soft bubble (radius 16). Assistant: plain text, 14/22, meta on hover. Work log rows 26px under “Worked for …”." className="col-span-2">
        <MessageUser>The reconnect test fails about 1 in 5 runs on CI. Can you find why?</MessageUser>
        <WorkLog label="Worked for 1m 12s" count="· 6 steps">
          <ToolCallRow verb="Ran" target="bun run test -- terminal/reconnect" duration="0.8s" state="running" />
          <ToolCallRow verb="Ran" target="bun run test -- terminal/reconnect" duration="0.8s" state="done" output="✓ 12 passed" />
          <ToolCallRow verb="Ran" target="bun run test -- terminal/reconnect" duration="0.8s" state="failed" output="✗ reconnect › waits for close (timeout)" />
        </WorkLog>
        <MessageAssistant meta="Opus 5 · 14s" onCopy={() => notify("copied")}>
          The test races the socket close against the 2s reconnect timer. When CI is slow, the timer fires first and the assertion sees a stale state. I’ll make the timer injectable and wait for the close event instead.
        </MessageAssistant>
        <MessageAssistant meta="Opus 5 · 14s · metaVisible" metaVisible onCopy={() => notify("copied")}>
          With metaVisible the copy and model · time row stays shown, as the chat screens draw it.
        </MessageAssistant>
      </Board>
      <Board title="Diff card" node="3034:745" note="Inline change summary in chat and review. Header: path (mono) +adds −dels. Body shows the hunk with tinted lines.">
        <DiffCard
          path="packages/gateway/src/terminal/reconnect.ts"
          adds={2}
          dels={1}
          onOpen={() => notify("open file")}
          lines={[
            { kind: "context", number: 41, text: "  const socket = connect(url);" },
            { kind: "del", number: 42, text: "  setTimeout(reconnect, 2000);" },
            { kind: "add", number: 42, text: "  const timer = deps.timer ?? setTimeout;" },
            { kind: "add", number: 43, text: '  socket.once("close", () => timer(reconnect, 2000));' },
            { kind: "context", number: 44, text: "  return socket;" },
          ]}
        />
      </Board>
      <Board title="Approval" node="3034:783" note="Shown above the composer while a chat waits. Same request also appears as Needs you in the sidebar, toast and Activity. ⌘↵ approves." className="col-span-2">
        <Approval title="claude wants to run a command" command="bun run test -- terminal/reconnect" where="in matrix-os · Main computer" onApprove={() => notify("approved")} onApproveAlways={() => notify("approved for chat")} onDeny={() => notify("denied")} />
      </Board>
      <Board title="Composer · Model menu" node="3034:634" note="Radius 16 card, 14px text, context row below. Send is disabled until there is text; streaming turns it into Stop. Model menu groups routes by access source." className="col-span-3">
        <Composer
          value={draft}
          onChange={setDraft}
          state={streaming ? "streaming" : "idle"}
          placeholder={streaming ? "Queue a follow-up…" : undefined}
          onSend={() => { notify(`send: ${draft}`); setDraft(""); setStreaming(true); }}
          onStop={() => setStreaming(false)}
          onAttach={() => notify("attach")}
          onMention={() => notify("mention")}
          onDictate={() => notify("dictate")}
          model={<ModelTrigger buttonRef={modelAnchor} mark={<AgentMark agent={model === "glm" || model === "kimi" ? "matrix" : "claude"} />} model={modelLabel} effort={effort[0]!.toUpperCase() + effort.slice(1)} expanded={menuOpen} onClick={() => setMenuOpen((was) => !was)} />}
          context={<><ComposerContext icon={FolderTree} label="matrix-os" /><ComposerContext icon={GitBranch} label="fix-ci" /><ComposerContext icon={Monitor} label="Main computer" onClick={() => notify("computer")} /></>}
          contextEnd={<ComposerContext icon={ShieldCheck} label="Ask before commands" onClick={() => notify("access")} />}
        />
        <Composer value="" onChange={() => undefined} onSend={() => undefined} state="disabled" placeholder="Main computer is offline. Reconnect to send." model={<ModelTrigger mark={<AgentMark agent="claude" />} model="Opus 5" effort="High" onClick={() => undefined} />} context={<><ComposerContext icon={Brain} label="My brain" /><ComposerContext icon={ListFilter} label="Sources: all" /><ComposerContext icon={Monitor} label="Main computer" /></>} contextEnd={<ComposerContext icon={Lock} label="Private" />} />
        <ModelMenu
          anchor={modelAnchor}
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          selected={model}
          onSelect={setModel}
          effort={effort}
          efforts={[{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }]}
          onEffort={(next) => setEffort(next as typeof effort)}
          groups={[
            { label: "Matrix AI", routes: [{ id: "glm", label: "GLM 5.3 Flash", mark: <AgentMark agent="matrix" />, note: "Included" }, { id: "kimi", label: "Kimi K3", mark: <AgentMark agent="matrix" />, note: "Credit" }] },
            { label: "Claude · your account", routes: [{ id: "opus-5", label: "Opus 5", mark: <AgentMark agent="claude" />, note: "Max" }, { id: "sonnet-5", label: "Sonnet 5", mark: <AgentMark agent="claude" />, note: "Max" }] },
            { label: "Codex · your account", routes: [{ id: "gpt", label: "GPT-5.5", mark: <AgentMark agent="codex" />, note: "Sign in to use", disabled: true }] },
            { label: "Antigravity · your Google account", routes: [{ id: "gemini", label: "Gemini 3 Pro", mark: <AgentMark agent="antigravity" />, note: "Install to use", disabled: true }] },
          ]}
        />
      </Board>
      <Board title="Store · Discover" node="3203:6884" note="Integration chip, creator avatar, step, app row, permission row, stat tile and evidence chip, promoted from sections 78 and 79." className="col-span-3">
        <Row>
          <IntegrationChip name="Slack" mark={<AgentMark agent="slack" letter="S" />} state="connected" />
          <IntegrationChip name="Slack" mark={<AgentMark agent="slack" letter="S" />} state="needs-connecting" onClick={() => notify("connect Slack")} />
          <IntegrationChip name="Slack" mark={<AgentMark agent="slack" letter="S" />} state="optional" />
          <IntegrationChip name="Slack" mark={<AgentMark agent="slack" letter="S" />} state="failed" />
          <Avatar name="Maya Ruiz" size={24} />
          <Step index={1} label="Step" state="done" />
          <Step index={1} label="Step" state="current" />
          <Step index={1} label="Step" state="upcoming" />
          <Step index={1} label="Connect" state="done" variant="flow" />
          <Step index={2} label="Check" state="current" variant="flow" />
          <Step index={3} label="Install" state="upcoming" variant="flow" />
          <EvidenceChip icon={Mic} label="Interview · AP clerk" onClick={() => notify("evidence")} />
        </Row>
        <div className="grid grid-cols-2 gap-6">
          <AppRow icon={<span className="flex size-10 items-center justify-center rounded-lg bg-tint-done text-tint-text-done"><Bot size={18} aria-hidden /></span>} name="Invoice Chaser" pitch="Nudges clients about unpaid invoices" meta="Finance · ★ 4.8" action={<Button size="sm" variant="secondary">Get</Button>} />
          <PermissionRow title="Read your Gmail" detail="Only messages that mention an invoice number. Never sends without asking." />
          <AppRow icon={<span className="flex size-10 items-center justify-center rounded-lg bg-tint-info text-tint-text-info"><Cpu size={18} aria-hidden /></span>} name="Build server" pitch="Runs agents while your laptop sleeps" meta="Computers · 2 online" action={<Button size="sm" variant="outline">Open</Button>} />
        </div>
      </Board>
      <SettingsParts notify={notify} />
      <FilesBoards notify={notify} />
    </div>
  );
}

function SettingsParts({ notify }: { notify(message: string): void }) {
  const [mode, setMode] = useState("system");
  const [accent, setAccent] = useState("green");
  const [policy, setPolicy] = useState("ask");
  const preview = (tone: string) => <span className={`block h-14 w-full ${tone}`} />;
  return (
    <Board title="Quota bar · Choice tile · Swatch · Radio row" node="3063:19737" note="Settings parts: usage windows (6px, warns at 80%), selectable tiles (Mode, Themes, Wallpaper), accent dots and radio rows." className="col-span-3">
      <Row className="gap-3">
        <QuotaBar label="5h window" percent={82} caption="5h 82% · resets in 1h 12m" />
        <QuotaBar label="Weekly window" percent={46} caption="week 46%" />
        <QuotaBar label="Weekly window" percent={61} tone="info" caption="5h 61%" />
        <QuotaBar label="Limit reached" percent={100} caption="5h 100%" />
      </Row>
      <Row className="gap-3">
        {[["light", "Light", "bg-surface-sunken"], ["dark", "Dark", "bg-action-primary"], ["system", "System", "bg-sidebar-hover"]].map(([id, label, tone]) => (
          <ChoiceTile key={id} width={140} label={label!} preview={preview(tone!)} selected={mode === id} onSelect={() => { setMode(id!); notify(`mode ${id}`); }} />
        ))}
        <ChoiceTile width={180} label="XP Classic" preview={preview("bg-tint-info")} selected={false} onSelect={() => notify("skin")} tag={<Pill tone="info">View · first-party</Pill>} description="Taskbar, Start menu and classic windows" />
      </Row>
      <Row className="gap-2">
        {[["green", "var(--brand-accent)"], ["blue", "var(--status-info)"], ["orange", "var(--status-needs-you)"], ["red", "var(--status-failed)"]].map(([id, color]) => (
          <Swatch key={id} label={id!} color={color!} selected={accent === id} onSelect={() => setAccent(id!)} />
        ))}
      </Row>
      <div role="radiogroup" aria-label="At a limit" className="flex flex-col gap-2.5">
        <RadioRow title="Ask me" description="Pause the agent and show the switch dialog" checked={policy === "ask"} onSelect={() => setPolicy("ask")} />
        <RadioRow title="Switch account, same model" description="Keeps the full context; next account in the order below" checked={policy === "switch"} onSelect={() => setPolicy("switch")} />
      </div>
      {/* Charts (3g.2 `3077:27602`, 11.3 `3096:50786`): trend lines, segment bar and cap bars. */}
      <TrendChart
        label="Daily cost"
        height={200}
        formatY={(value) => (value ? `$${value}` : "0")}
        xLabels={["Nov 8", "Nov 23", "Dec 7"]}
        series={[
          { id: "codex", label: "Codex", color: "var(--text-primary)", fill: true, values: [20, 30, 40, 280, 120, 60, 40, 500, 90, 60, 230, 40] },
          { id: "claude", label: "Claude", color: "var(--mark-claude)", fill: true, values: [520, 40, 440, 300, 60, 30, 20, 30, 20, 40, 30, 20] },
        ]}
      />
      <TrendChart label="Spend to month end" height={140} ticks={false} cap={{ value: 3000, label: "Cap $3,000" }} series={[{ id: "spend", label: "Spend", color: "var(--text-primary)", dashedFrom: 8, values: [400, 600, 800, 900, 1200, 1400, 1800, 2100, 2422, 2600, 2800, 2950] }]} />
      <SegmentBar label="Cost by type" segments={[
        { id: "input", label: "Input", value: 396, display: "$396.15", color: "var(--text-muted)" },
        { id: "read", label: "Cache read", value: 1299, display: "$1,299.26", color: "var(--border-strong)" },
        { id: "output", label: "Output", value: 363, display: "$363.50", color: "var(--text-primary)" },
      ]} />
      <CapBar name="matrix-os" caption="$1,840 of $2,000" percent={92} color="var(--status-needs-you)" />
    </Board>
  );
}
