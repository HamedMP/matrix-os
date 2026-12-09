import { ChevronRight, Download, Laptop, Monitor, Server, Terminal } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { AgentMark, Button, Icon, Kbd, MachineChip, Popover, Spinner } from "@matrix-os/studio-ui";
import { isTerminalTab, isThisMac, layoutOf, openTerminal } from "./actions";
import { createLocal, LOCAL_WORKSPACE, localBridge, localHarnesses } from "./local";
import { installCommand, listHarnesses, type HarnessState } from "./agents";
import { createTab, ensureWorkspace, generatedName } from "./api";
import { computerBase } from "./events";
import { hintKeys } from "./hints";
import { TERMINAL_KEYS } from "./keymap";
import { focusedLeaf } from "./layout";
import { factsKey } from "./model";
import { useTerminals } from "./store";

const WIDTH = 380;

/** Runs another feature's command by id. Loaded on use: the shell's command module imports the registry. */
async function runCommandById(client: Parameters<typeof shellContext>[0], id: string): Promise<void> {
  const { allCommands, runCommand } = await import("@/shell/commands");
  const command = allCommands().find((candidate) => candidate.id === id);
  if (command) runCommand(command, shellContext(client));
}
const KIND_ICON = { cloud: Monitor, "this-mac": Laptop, ssh: Server, "offline-laptop": Laptop } as const;

/**
 * The terminal "+" menu (Figma 25.1 `3127:74396`): new terminal on a computer — a shell,
 * or a harness the computer has installed; a missing one installs in a visible terminal.
 * Opens under the tab bar's "+" (from the "+" picker's "Agent…" entry or the palette).
 */
export function AgentMenu() {
  const computer = useTerminals((state) => state.agentMenu);
  if (!computer) return null;
  return <Menu computer={computer} onClose={() => useTerminals.setState({ agentMenu: null, agentProject: null })} />;
}

type Row = { kind: "shell" } | { kind: "harness"; harness: HarnessState } | { kind: "manage" };

function Menu({ computer, onClose }: { computer: string; onClose(): void }) {
  const client = useClient();
  const { computers } = useComputers();
  const target = computers.find((candidate) => candidate.slot === computer);
  const anchor = useRef<HTMLSpanElement>(null);
  const [harnesses, setHarnesses] = useState<HarnessState[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const local = isThisMac(computer) && localBridge() !== null;
    (local ? localHarnesses() : computerBase(client, computer).then(listHarnesses)).then((list) => { if (!cancelled) setHarnesses(list); }).catch((error: unknown) => {
      console.warn("[studio] agents list unavailable", error instanceof Error ? error.message : "unknown");
      if (!cancelled) setFailed(true);
    });
    return () => { cancelled = true; };
  }, [client, computer]);

  // Under the tab bar's "+", centred on it (Figma: 380 wide, 34px below the bar).
  const plus = document.querySelector<HTMLElement>("[aria-label='New tab']")?.getBoundingClientRect();
  const left = plus ? plus.left + plus.width / 2 - WIDTH / 2 : window.innerWidth / 2 - WIDTH / 2;
  const top = plus ? plus.bottom + 30 : 72;

  const start = async (key: string, command?: string[], agent?: string, name = generatedName()) => {
    setBusy(key);
    try {
      const ctx = shellContext(client);
      if (isThisMac(computer) && localBridge()) {
        // This Mac: herdr-core starts the shell or the harness itself (its command line is fixed in main).
        const project = useTerminals.getState().agentProject;
        const tabId = await createLocal({ ...(agent ? { agent } : {}), ...(project ? { folder: project.cwd } : {}) });
        onClose();
        openTerminal(ctx, { computer, workspaceId: LOCAL_WORKSPACE, tabId });
        return;
      }
      const base = await computerBase(client, computer);
      const project = useTerminals.getState().agentProject;
      const active = !project && isTerminalTab(ctx.activeTab) && ctx.activeTab.computer === computer ? layoutOf(ctx.activeTab) : null;
      const near = active ? useTerminals.getState().facts[factsKey(computer, focusedLeaf(active).target.workspaceId, focusedLeaf(active).target.tabId)] : undefined;
      const workspaceId = project ? (await ensureWorkspace(base, project.id)).id : near?.workspaceId ?? (await ensureWorkspace(base)).id;
      const tab = await createTab(base, workspaceId, { name, cwd: project?.cwd ?? (near?.cwd || "projects"), ...(command ? { command } : {}) });
      onClose();
      openTerminal(ctx, { computer, workspaceId, tabId: tab.id });
      if (agent) {
        // The launch record names the harness; until the list refreshes, keep it locally for the mark and title.
        useTerminals.getState().setFacts((all) => {
          const key2 = factsKey(computer, workspaceId, tab.id);
          const current = all[key2];
          return current ? { ...all, [key2]: { ...current, agent } } : all;
        });
      }
    } catch (error: unknown) {
      console.warn("[studio] terminal start failed", error instanceof Error ? error.message : "unknown");
      shellContext(client).notify({ id: "terminal-failed", tone: "error", title: "Couldn't start the terminal", body: "Try again in a moment." });
      setBusy(null);
    }
  };

  const rows: Row[] = [{ kind: "shell" }, ...(harnesses ?? []).map((harness): Row => ({ kind: "harness", harness })), { kind: "manage" }];

  return (
    <>
      {createPortal(<span ref={anchor} aria-hidden className="pointer-events-none fixed size-0" style={{ left, top }} />, document.body)}
      <Popover anchor={anchor} open onClose={onClose} label="New terminal" role="menu" width={WIDTH} className="flex flex-col gap-0.5 p-1.5">
        <div className="flex items-center gap-2 px-2.5 py-1">
          <span className="type-small text-text-muted">New terminal on</span>
          <MachineChip name={target?.label ?? "Main computer"} icon={target ? KIND_ICON[target.kind] : Monitor}
            state={target?.health === "offline" ? "offline" : target?.health === "reconnecting" ? "reconnecting" : "connected"} />
        </div>
        {rows.map((row) => {
          if (row.kind === "shell") {
            return (
              <MenuRow key="shell" lead={<Icon icon={Terminal} size={16} className="text-text-muted" />} title="Shell"
                trail={busy === "shell" ? <Spinner size={12} /> : <Kbd>{hintKeys(TERMINAL_KEYS.newTerminal)}</Kbd>}
                onSelect={() => void start("shell")} />
            );
          }
          if (row.kind === "manage") {
            return (
              <div key="manage" className="contents">
                <div role="separator" className="my-px h-px bg-border-default" />
                <MenuRow lead={<Icon icon={Terminal} size={16} className="text-text-muted" />} title="Manage agents…" sub="Settings → Agents & providers"
                  trail={<Icon icon={ChevronRight} size={14} className="text-text-muted" />}
                  onSelect={() => { onClose(); void runCommandById(client, "settings.agents"); }} />
              </div>
            );
          }
          const { harness } = row;
          const missing = harness.state === "missing";
          const sub = harness.state === "installed" ? "Installed" : missing ? (harness.installPackage ? "Not installed · npm install, about 40 s" : "Not installed") : "Status unknown";
          return (
            <MenuRow
              key={harness.id}
              lead={<AgentMark agent={harness.id} />}
              title={harness.label}
              sub={sub}
              trail={busy === harness.id ? <Spinner size={12} /> : missing && harness.installPackage ? (
                <Button size="sm" variant="primary" tabIndex={-1} onClick={(event) => { event.stopPropagation(); void start(harness.id, installCommand(harness), undefined, `install ${harness.id}`); }}>
                  <Icon icon={Download} size={12} />Install
                </Button>
              ) : null}
              disabled={missing && !harness.installPackage}
              onSelect={() => void (missing ? harness.installPackage && start(harness.id, installCommand(harness), undefined, `install ${harness.id}`) : start(harness.id, [harness.command], harness.id))}
            />
          );
        })}
        {!harnesses && !failed ? <div className="flex h-9 items-center px-2.5"><Spinner size={12} /></div> : null}
        {failed ? <div className="type-small px-2.5 py-2 text-text-muted">Couldn't read this computer's agents.</div> : null}
      </Popover>
    </>
  );
}

function MenuRow({ lead, title, sub, trail, onSelect, disabled = false }: {
  lead: ReactNode; title: string; sub?: string; trail?: ReactNode; onSelect(): void; disabled?: boolean;
}) {
  return (
    <div
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      onClick={() => { if (!disabled) onSelect(); }}
      onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && !disabled) { event.preventDefault(); onSelect(); } }}
      className={`flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-[7px] outline-none hover:bg-sidebar-hover focus-visible:bg-sidebar-selected ${disabled ? "opacity-50" : ""}`}
    >
      {lead}
      <span className="flex min-w-0 flex-col gap-px">
        <span className="type-body-medium truncate text-text-primary">{title}</span>
        {sub ? <span className="type-small truncate text-text-muted">{sub}</span> : null}
      </span>
      <span className="flex-1" />
      {trail}
    </div>
  );
}
