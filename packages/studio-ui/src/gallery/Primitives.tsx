import { ClipboardCopy, Columns2, ExternalLink, MessageSquare, Pencil, Plus, SquareTerminal, Terminal, X } from "lucide-react";
import { SwarmIcon } from "../foundations/icons";
import { useRef, useState } from "react";
import { Button, IconButton } from "../components/button";
import { Kbd, Pill } from "../components/badges";
import { ConfirmDialog, EmptyState, ErrorBanner, InfoTip, Toast, Tooltip } from "../components/feedback";
import { Checkbox, Input, PageTabs, SearchField, SegmentedControl, Select, Switch } from "../components/form";
import { AgentMark, Avatar, ComputerMark, MachineChip } from "../components/identity";
import { BRAND_LOGOS, BrandLogo, type BrandName } from "../components/brand-logo";
import { AVATAR_COLORS, MemberTile } from "../components/member-tile";
import { FilterChip, InboxRow } from "../components/activity";
import { Mascot3D, MASCOTS_3D, type Mascot3DName } from "../components/mascot";
import { NeedMeter, RABBIT_HEADS, RabbitAvatar, type RabbitFur } from "../components/rabbit";
import { Menu, MenuItem, MenuSeparator } from "../components/popover";
import { StatusGlyph } from "../components/status";
import { Board, Row } from "./Board";

const AGENTS = ["claude", "codex", "opencode", "pi", "hermes", "matrix", "shell", "antigravity"] as const;

export function Primitives({ notify }: { notify(message: string): void }) {
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const [checked, setChecked] = useState(true);
  const [sort, setSort] = useState<"recent" | "name" | "status">("recent");
  const [page, setPage] = useState<"schedules" | "runs">("schedules");
  const [effort, setEffort] = useState<"low" | "medium" | "high">("high");
  const [launch, setLaunch] = useState<"terminal" | "agent" | "chat">("terminal");
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const menuAnchor = useRef<HTMLButtonElement>(null);
  return (
    <div className="grid grid-cols-3 gap-6">
      <Board title="Status" node="3030:31" note="One status lane for terminals, chats and agents. Working spins; Needs you is the only orange; Done fades to idle after you look.">
        <Row>
          {(["working", "needs-you", "done", "failed", "idle", "offline"] as const).map((status) => (
            <StatusGlyph key={status} status={status} />
          ))}
        </Row>
      </Board>
      <Board title="Pill" node="3030:56" note="Compact state label (11/14 medium). Use for Needs you, Failed, Beta, plan names.">
        <Row>
          {(["neutral", "working", "needs-you", "done", "failed", "info", "brand"] as const).map((tone) => (
            <Pill key={tone} tone={tone}>Needs you</Pill>
          ))}
        </Row>
      </Board>
      <Board title="Kbd" node="3030:62" note="Shortcut hint. 18px, hairline, muted.">
        <Row>
          <Kbd>⌘K</Kbd>
          <Kbd>⌘↵</Kbd>
          <Kbd>⇧⌘T</Kbd>
        </Row>
      </Board>
      <Board title="Button" node="3030:126" note="Studio density. sm 24px / md 28px, radius 8, 12-13px medium. One primary per view." className="col-span-2">
        <Row>
          {(["primary", "secondary", "outline", "ghost", "destructive"] as const).map((variant) => (
            <span key={variant} className="contents">
              <Button size="sm" variant={variant} onClick={() => notify(`${variant} sm`)}>Continue</Button>
              <Button size="md" variant={variant} onClick={() => notify(`${variant} md`)}>Continue</Button>
            </span>
          ))}
        </Row>
        <Row>
          <Button variant="primary" icon={MessageSquare}>New chat</Button>
          <Button variant="outline" icon={Terminal}>New terminal</Button>
          <Button variant="secondary" loading>Saving</Button>
          <Button variant="outline" disabled>Disabled</Button>
        </Row>
      </Board>
      <Board title="Icon button" node="3030:160" note="Toolbar and rail actions. Hover = sidebar/hover, Active/pressed = sidebar/selected.">
        <Row>
          <IconButton icon={Plus} label="New" />
          <IconButton icon={Plus} label="New (active)" active />
          <IconButton icon={Plus} label="New" size="md" />
          <IconButton icon={Plus} label="New (active)" size="md" active />
          <Tooltip label="Split right ⌘D">
            <IconButton icon={Columns2} label="Split right" tooltip={false} />
          </Tooltip>
        </Row>
      </Board>
      <Board title="Input" node="3030:176" note="28px field, radius 8, hairline. Focus swaps the border to ring; no inner glow inside palettes.">
        <Row>
          <Input placeholder="Type here" className="w-[240px]" aria-label="Default input" />
          <Input defaultValue="Type here" invalid className="w-[240px]" aria-label="Invalid input" />
          <Input placeholder="Type here" disabled className="w-[240px]" aria-label="Disabled input" />
        </Row>
      </Board>
      <Board title="Sidebar search" node="3030:196" note="Filled field on chrome, ⌘K hint. Focus lifts it to the base surface." surface="chrome">
        <SearchField className="w-[236px]" aria-label="Search" />
      </Board>
      <Board title="Switch · Checkbox" node="3030:206" note="28×16 track. On = primary.">
        <Row>
          <Switch checked={on} onChange={setOn} label="On" />
          <Switch checked={off} onChange={setOff} label="Off" />
          <Checkbox checked={checked} onChange={setChecked}>Remember model per project</Checkbox>
        </Row>
      </Board>
      <Board title="Select" node="3030:214" note="Value + chevron, 28px.">
        <Row>
          <Select
            label="Sort"
            value={sort}
            onChange={(next) => setSort(next as typeof sort)}
            options={[
              { value: "recent", label: "Most recent" },
              { value: "name", label: "Name" },
              { value: "status", label: "Status", hint: "Needs you first" },
            ]}
          />
        </Row>
      </Board>
      <Board title="Page tab · Segmented" node="3030:224" note="Underlined page tabs (Schedules / Runs). 2px primary underline when active. Segments pick one of a few values.">
        <PageTabs label="Schedules" value={page} onChange={(next) => setPage(next as typeof page)} tabs={[{ value: "schedules", label: "Schedules" }, { value: "runs", label: "Runs", count: 12 }]} />
        <PageTabs label="Agents" value="running" onChange={() => undefined} tabs={[{ value: "running", label: "Running", count: 10 }, { value: "activity", label: "Activity", count: 2, attention: true }]} />
        <Row>
          <SegmentedControl label="Filter agents" variant="plain" value="all" onChange={() => undefined}
            options={[{ value: "all", label: "All", count: 14 }, { value: "needs-you", label: "Needs you", count: 3 }, { value: "working", label: "Working", count: 7 }]} />
        </Row>
        <Row>
          <SegmentedControl label="Effort" value={effort} onChange={(next) => setEffort(next as typeof effort)} options={[{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }]} />
        </Row>
        <Row>
          <SegmentedControl
            label="Open a"
            size="lg"
            value={launch}
            onChange={(next) => setLaunch(next as typeof launch)}
            options={[{ value: "terminal", label: "Terminal", icon: SquareTerminal }, { value: "agent", label: "Agent", icon: SwarmIcon }, { value: "chat", label: "Chat", icon: MessageSquare }]}
          />
        </Row>
        {/* `fill`: equal segments across the width (3a.2 SSH sign-in, 3040:6070). */}
        <div className="w-[510px]">
          <SegmentedControl label="Sign in with" size="lg" fill value={effort} onChange={(next) => setEffort(next as typeof effort)} options={[{ value: "low", label: "SSH agent" }, { value: "medium", label: "Key file" }, { value: "high", label: "Password" }]} />
        </div>
      </Board>
      <Board title="Agent mark" node="3030:251" note="16px identity tile for harnesses. Letter tiles for anything without a mark.">
        <Row>
          {AGENTS.map((agent) => (
            <AgentMark key={agent} agent={agent} label={agent} />
          ))}
          <AgentMark agent="gemini-cli" label="gemini-cli" />
          <AgentMark agent="claude" size={24} label="claude large" />
        </Row>
      </Board>
      <Board title="Machine chip · Computer mark" node="3031:700" note="Where something runs. Connected dot, reconnecting spinner, offline ring + faint text. Section 89 marks lead when a computer has an identity.">
        <Row>
          <MachineChip name="Main computer" state="connected" />
          <MachineChip name="Main computer" state="reconnecting" />
          <MachineChip name="Main computer" state="offline" />
        </Row>
        <Row>
          <MachineChip name="This Mac" identity={{ emoji: "🐙", color: "cyan" }} onClick={() => notify("This Mac")} />
          <ComputerMark identity={{ emoji: "🐇", color: "violet" }} />
          <ComputerMark identity={{ emoji: "🦊", color: "pink" }} size="lg" />
          <Avatar name="Maya Ruiz" />
          <Avatar name="Maya Ruiz" size={28} />
          <Avatar name="Yuhan" size={40} color="violet" />
          <Avatar name="Nima" size={28} color="cyan" />
        </Row>
      </Board>
      <Board title="Brand logos · Member tile" node="3074:25388" note="Third-party marks (logo/*) at 14px in rows. GitHub follows the text colour. People are circles in an avatar colour; AI employees are brand-accent squares (15.1).">
        <Row>
          {(Object.keys(BRAND_LOGOS) as BrandName[]).map((brand) => (
            <BrandLogo key={brand} brand={brand} />
          ))}
        </Row>
        <Row>
          {AVATAR_COLORS.map((color) => (
            <MemberTile key={color} name={color} kind="person" color={color} />
          ))}
          <MemberTile name="Nova" kind="ai" />
          <MemberTile name="Rex" kind="ai" size={24} />
        </Row>
        <Row>
          {(Object.keys(MASCOTS_3D) as Mascot3DName[]).map((name) => <Mascot3D key={name} name={name} size={64} />)}
        </Row>
      </Board>
      <Board title="Rabbit avatar · Need meter" node="3179:121547" note="One plush head per fur colour (76-H), 20-56px. Need meter from R.1: green, orange under half.">
        <Row>
          {(Object.keys(RABBIT_HEADS) as RabbitFur[]).map((fur) => <RabbitAvatar key={fur} fur={fur} size={40} label={fur} />)}
        </Row>
        <Row>
          <RabbitAvatar fur="sky" size={56} />
          <RabbitAvatar fur="cream" size={26} />
          <RabbitAvatar fur="plum" size={26} dimmed />
        </Row>
        <Row>
          <NeedMeter label="Needs" percent={90} />
          <NeedMeter label="Needs" percent={20} />
        </Row>
      </Board>
      <Board title="Inbox row · Filter chip" node="3314:223965" note="One Activity row everywhere (34.4, 3c.3, 90.x): context + pill, 14 medium title, muted line, fixed actions. The selected row is outlined in its kind's colour." className="col-span-2">
        <Row>
          <FilterChip label="All" />
          <FilterChip label="Stalled · 1" selected />
          <FilterChip label="Deadlock" />
          <FilterChip label="Linear · ENG" variant="outline" />
          <FilterChip label="All 11" variant="tag" />
          <FilterChip label="Browsers 4" variant="tag" selected />
        </Row>
        <InboxRow context="ws11-team · opencode · kiki-staging" pill={{ label: "Stalled", tone: "needs-you" }} title="No progress for 14 min" line="Idle since 13:58 · re-ping in 16m."
          selected onSelect={() => notify("row")} actions={<><Button size="sm" variant="primary">Nudge</Button><Button size="sm">Interrupt</Button><Button size="sm" variant="ghost">Open</Button></>} />
        <InboxRow context="ws6-rabbits → ws4-agents" pill={{ label: "Prevented", tone: "neutral" }} title="Wait blocked · 409 wait_cycle" tone="info" onSelect={() => notify("row")} />
      </Board>
      <Board title="Menu" node="3032:316" note="Floating layer: raised surface, hairline, float shadow, 4px inset. 28px rows, radius 6, icon + label + shortcut. Destructive uses failed text.">
        <Row>
          <Button ref={menuAnchor} variant="outline" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((was) => !was)}>Open menu</Button>
        </Row>
        <Menu anchor={menuAnchor} open={menuOpen} onClose={() => setMenuOpen(false)} label="Terminal actions" title="fix-ci · claude">
          <MenuItem icon={ExternalLink} shortcut="↵" onSelect={() => { setMenuOpen(false); notify("Open in a tab"); }}>Open in a tab</MenuItem>
          <MenuItem icon={Columns2} shortcut="⌘D" onSelect={() => { setMenuOpen(false); notify("Split right"); }}>Split right</MenuItem>
          <MenuItem icon={Pencil} onSelect={() => { setMenuOpen(false); notify("Rename"); }}>Rename</MenuItem>
          <MenuItem icon={ClipboardCopy} onSelect={() => { setMenuOpen(false); notify("Copy address"); }}>Copy address</MenuItem>
          <MenuSeparator />
          <MenuItem icon={X} shortcut="⌘W" destructive onSelect={() => { setMenuOpen(false); setConfirmOpen(true); }}>Close terminal</MenuItem>
        </Menu>
        <ConfirmDialog
          open={confirmOpen}
          title="Close running terminal?"
          description="claude is still working in fix-ci. Closing stops the agent and its command."
          confirmLabel="Close terminal"
          dontAskLabel="Don't ask again for running terminals"
          onConfirm={() => { setConfirmOpen(false); notify("Closed"); }}
          onCancel={() => setConfirmOpen(false)}
        />
      </Board>
      <Board title="Toast" node="3032:412" note="Top-right, one stack (shared notification host). Needs you persists until handled; Done auto-dismisses after 6s." className="col-span-2">
        <div className="grid grid-cols-2 gap-3">
          {(["needs-you", "done", "failed", "update"] as const).map((kind) => (
            <Toast
              key={kind}
              kind={kind}
              title="fix-ci needs you"
              body="claude wants to run bun run test -- terminal"
              onDismiss={() => notify(`dismiss ${kind}`)}
              actions={
                <>
                  <Button size="sm" variant="secondary">{kind === "update" ? "Restart" : kind === "needs-you" ? "Review" : "Open"}</Button>
                  <Button size="sm" variant="ghost">Dismiss</Button>
                </>
              }
            />
          ))}
        </div>
      </Board>
      <Board title="Empty state · Error banner · Info tip" node="3032:470" note="One line, two actions; icon in a 40px soft circle. Errors are inline, tinted, one sentence + one action. Details go behind an i.">
        <EmptyState
          icon={Terminal}
          title="Nothing open in matrix-os"
          description="Start a chat or a terminal. Both keep running on Main computer when you close Matrix."
          actions={
            <>
              <Button variant="primary" icon={MessageSquare}>New chat</Button>
              <Button variant="outline" icon={Terminal}>New terminal</Button>
            </>
          }
        />
        <ErrorBanner message="The model stopped before finishing. Your message is saved." action={<Button size="sm" variant="outline">Retry</Button>} />
        <Row>
          <span className="type-body text-text-primary">Ask before commands</span>
          <InfoTip>Agents ask before running shell commands on this computer. Change it per project in Settings.</InfoTip>
        </Row>
      </Board>
    </div>
  );
}
