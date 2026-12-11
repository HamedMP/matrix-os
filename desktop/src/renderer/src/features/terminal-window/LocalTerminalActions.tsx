// The "+" choices and inline rename for This Computer terminals, as in Herdr's
// tab bar: a plain shell or one of the known coding agents.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Plus } from "lucide-react";
import { HerdrAgentMark } from "@matrix-os/ui/terminal/herdr-agent-mark";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import type { LocalTerminalAgent } from "../../../../shared/local-terminals";
import { invoke } from "../../lib/operator";

type AgentAvailability = Record<LocalTerminalAgent, boolean>;

/** Which agents This computer's login shell can start (main process, cached briefly); null when unknown. */
async function loadLocalAgents(): Promise<AgentAvailability | null> {
  const result = await invoke("local-terminal:agents", {});
  return result.status === "ready" ? result.agents : null;
}

const AGENTS: Array<{ id: LocalTerminalAgent; label: string }> = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "opencode", label: "OpenCode" },
  { id: "pi", label: "Pi" },
];

const secondaryText = { color: "var(--text-secondary, var(--color-muted-foreground))" };
const itemClass = "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] outline-none hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-current disabled:opacity-50";

/** The "+" menu, as the app's other menus: it overlays the list and closes on any outside click or Escape. */
export function NewLocalTerminalMenu({ creating, onCreate, compact = false, loadAgents = loadLocalAgents }: {
  creating: boolean;
  /** Replaced in tests. */
  loadAgents?: () => Promise<AgentAvailability | null>;
  onCreate(launch: { agent?: LocalTerminalAgent }): void;
  /** Just the `+`, as beside a machine in the sidebar. */
  compact?: boolean;
}) {
  // Asked each time the menu opens, so an agent installed meanwhile shows up. Unknown keeps every agent startable.
  const [agents, setAgents] = useState<AgentAvailability | null>(null);
  const check = useRef(0);
  const onOpenChange = (open: boolean) => {
    if (!open) return;
    const current = ++check.current;
    loadAgents().then(
      (value) => { if (current === check.current) setAgents(value); },
      (error: unknown) => {
        console.warn("[terminal-window] agent check unavailable:", error instanceof Error ? error.name : "UnknownError");
        if (current === check.current) setAgents(null);
      },
    );
  };
  return (
    <DropdownMenu.Root onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        {compact ? (
          <button type="button" disabled={creating} aria-label="New terminal" title={creating ? "Starting…" : "New terminal"}
            className="no-drag flex size-6 shrink-0 items-center justify-center rounded outline-none hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-current disabled:opacity-50"
            style={secondaryText}>
            <Plus size={13} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" disabled={creating} className={itemClass} style={secondaryText}>
            <Plus size={12} aria-hidden="true" className="shrink-0" />
            {creating ? "Starting…" : "New terminal"}
          </button>
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          aria-label="Start"
          align="start"
          sideOffset={4}
          className="fade-in min-w-[180px] rounded-lg border p-1"
          style={{ zIndex: DESKTOP_Z_INDEX.popover, background: "var(--bg-overlay)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-2)" }}
        >
          <MenuChoice label="Shell" onSelect={() => onCreate({})} />
          <DropdownMenu.Separator className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
          {AGENTS.map((agent) => (
            <MenuChoice key={agent.id} label={agent.label} agent={agent.id} onSelect={() => onCreate({ agent: agent.id })}
              status={agents ? (agents[agent.id] ? "Installed" : "Not found in your shell") : undefined}
              disabled={agents ? !agents[agent.id] : false} />
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function MenuChoice({ label, agent, onSelect, status, disabled = false }: {
  label: string; agent?: LocalTerminalAgent; onSelect(): void; status?: string; disabled?: boolean;
}) {
  const statusId = useId();
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      disabled={disabled}
      aria-label={label}
      aria-describedby={status ? statusId : undefined}
      className="flex cursor-default items-start gap-2 rounded-md px-2.5 py-1.5 text-[12px] outline-none data-[highlighted]:bg-[var(--bg-hover)] data-[disabled]:opacity-60"
      style={{ color: "var(--text-primary)" }}
    >
      <HerdrAgentMark agent={agent} size={14} decorative />
      <span className="flex flex-col">
        <span>{label}</span>
        {status && <span id={statusId} className="text-[11px]" style={secondaryText}>{status}</span>}
      </span>
    </DropdownMenu.Item>
  );
}

/** Inline rename for one terminal; the name shows on every client of this core. */
export function LocalTerminalRenameInput({ title, onDone }: { title: string; onDone(name: string | null): void }) {
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- the input mounts fresh for each rename; the title only seeds the draft
  const [draft, setDraft] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  // The person just pressed Rename: move focus into the field they asked for.
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  // Enter or Escape ends the edit, and the blur that follows must not end it again.
  const finished = useRef(false);
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const name = draft.trim().slice(0, 64);
    onDone(save && name && name !== title ? name : null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") finish(true);
    if (event.key === "Escape") finish(false);
  };
  return (
    <input ref={input} aria-label="Terminal name" value={draft} maxLength={64}
      onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} onBlur={() => finish(true)}
      className="mx-2 my-0.5 min-w-0 flex-1 rounded border bg-transparent px-1 py-0.5 text-[12px] outline-none" />
  );
}
