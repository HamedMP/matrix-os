import { Check, Laptop, MessageSquare, Monitor, Server, SquareTerminal } from "lucide-react";
import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import type { LucideIcon } from "lucide-react";
import { useClient } from "@/platform/client";
import type { ComputerKind, StudioComputer } from "@/platform/computers";
import { IS_MAC } from "@/platform/keys";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { newTerminal } from "@/features/terminals/actions";
import { useTerminals } from "@/features/terminals/store";
import { cx, Dot, Icon, Popover, SegmentedControl, Select, Spinner, StatusGlyph, SwarmIcon } from "@matrix-os/studio-ui";
import { useProjectsStore } from "./projects";
import { useAllSessionRows } from "./use-sessions";

/**
 * The New… launch picker (Figma 3b.16 `3090:46184`): what to open (Terminal, Agent, Chat),
 * which computer runs it, and in which project. Opens from each computer's and project's "+".
 * ↑↓ or ⌘1–9 pick the computer, ↵ opens, ⌘↵ splits beside the focused terminal.
 */

export type LaunchKind = "terminal" | "agent" | "chat";
const KINDS = [
  { value: "terminal" as const, label: "Terminal", icon: SquareTerminal },
  { value: "agent" as const, label: "Agent", icon: SwarmIcon },
  { value: "chat" as const, label: "Chat", icon: MessageSquare },
];
const NO_PROJECT = "none";
const WIDTH = 380;

export function computerIcon(kind: ComputerKind): LucideIcon {
  return kind === "cloud" ? Monitor : kind === "this-mac" ? Laptop : Server;
}

const KIND_WORD: Record<ComputerKind, string> = { cloud: "cloud", "this-mac": "local", ssh: "ssh", "offline-laptop": "laptop" };

export interface LaunchOptions { kind: LaunchKind; computer: string; project: { id: string; cwd: string } | null; split: boolean }

/** Runs the chosen launch: a terminal, the 25.1 agent menu, or a chat on that computer. */
export function launch(client: Parameters<typeof shellContext>[0], options: LaunchOptions): void {
  const ctx = shellContext(client);
  if (options.kind === "terminal") {
    void newTerminal(ctx, options.computer, { ...(options.project ? { project: options.project } : {}), split: options.split });
    return;
  }
  if (options.kind === "agent") {
    useTerminals.setState({ agentMenu: options.computer, agentProject: options.project });
    return;
  }
  const chat = registry.newTab.find((action) => action.id === "chat.new-tab");
  if (chat) chat.run(ctx, options.computer);
  else ctx.notify({ id: "launch-chat", tone: "info", title: "Chat isn't ready yet", body: "Try again in a moment." });
}

export function LaunchPicker({ anchor, open, onClose, computer: preset, project: presetProject, kind: presetKind = "terminal" }: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose(): void;
  computer?: string;
  project?: string;
  kind?: LaunchKind;
}) {
  if (!open) return null;
  return <Picker anchor={anchor} onClose={onClose} preset={preset} presetProject={presetProject} presetKind={presetKind} />;
}

function Picker({ anchor, onClose, preset, presetProject, presetKind }: {
  anchor: RefObject<HTMLElement | null>; onClose(): void; preset?: string; presetProject?: string; presetKind: LaunchKind;
}) {
  const client = useClient();
  const { computers } = useComputers();
  const rows = useAllSessionRows();
  const byComputer = useProjectsStore((state) => state.byComputer);
  const activeComputer = useWorkspace((state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.computer ?? null);
  const [kind, setKind] = useState<LaunchKind>(presetKind);
  const usable = computers.filter((computer) => computer.health !== "offline");
  const [target, setTarget] = useState<string | undefined>(preset ?? activeComputer ?? usable[0]?.slot);
  const projects = useMemo(() => (target ? byComputer[target] ?? [] : []), [byComputer, target]);
  const [projectId, setProjectId] = useState<string>(presetProject ?? NO_PROJECT);

  useEffect(() => { if (target) void useProjectsStore.getState().refresh(client, target); }, [client, target]);
  // A project belongs to one computer: switching computers drops it unless that computer has it too.
  useEffect(() => { if (projectId !== NO_PROJECT && byComputer[target ?? ""] && !projects.some((project) => project.id === projectId)) setProjectId(NO_PROJECT); }, [projects, projectId, target, byComputer]);

  const running = (slot: string) => rows.filter((row) => row.computer === slot && row.status !== "offline" && row.status !== "failed").length;

  const go = (split: boolean) => {
    if (!target) return;
    const project = projects.find((candidate) => candidate.id === projectId);
    onClose();
    launch(client, { kind, computer: target, project: project ? { id: project.id, cwd: project.cwd } : null, split });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The project list is portaled but bubbles here through React: leave its keys alone.
    if (!event.currentTarget.contains(event.target as Node)) return;
    const mod = IS_MAC ? event.metaKey : event.ctrlKey;
    if (mod && /^[1-9]$/.test(event.key)) {
      const pick = computers[Number(event.key) - 1];
      if (pick && pick.health !== "offline") setTarget(pick.slot);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Enter" && (event.target as HTMLElement).getAttribute("role") !== "combobox" && !(event.target as HTMLElement).closest("[aria-haspopup=listbox]")) {
      event.preventDefault();
      event.stopPropagation();
      go(mod);
      return;
    }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && (event.target as HTMLElement).dataset.target !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      const at = usable.findIndex((computer) => computer.slot === target);
      const next = usable[(at + (event.key === "ArrowDown" ? 1 : -1) + usable.length) % usable.length];
      if (next) {
        setTarget(next.slot);
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-target="${CSS.escape(next.slot)}"]`)?.focus());
      }
    }
  };

  return (
    <Popover anchor={anchor} open onClose={onClose} label="New" width={WIDTH} side="right" className="rounded-xl! p-1.5!">
      <div className="flex flex-col gap-0.5" onKeyDown={onKeyDown}>
        <SegmentedControl<LaunchKind> label="Open a" size="lg" value={kind} onChange={setKind} options={KINDS} className="w-full" />
        <div className="flex items-start px-2.5 pt-2.5 pb-1">
          <span className="type-caption-medium text-text-faint">Run on</span>
          <span className="min-w-px flex-1" />
          {computers.length > 1 ? <span className="type-caption text-text-faint">{IS_MAC ? "⌘" : "Ctrl+"}1–{Math.min(9, computers.length)}</span> : null}
        </div>
        <div role="radiogroup" aria-label="Run on" className="flex flex-col gap-0.5">
          {computers.map((computer) => (
            <TargetRow
              key={computer.slot}
              computer={computer}
              selected={computer.slot === target}
              sub={[KIND_WORD[computer.kind], computer.health === "offline" ? "offline" : computer.health === "reconnecting" ? "reconnecting…" : `${running(computer.slot)} running`].join(" · ")}
              onSelect={() => setTarget(computer.slot)}
              onOpen={() => go(false)}
            />
          ))}
          {computers.length === 0 ? <div className="type-small px-2.5 py-2 text-text-muted">No computers yet</div> : null}
        </div>
        <div className="flex items-center gap-2 border-t border-border-default px-2.5 py-2">
          <span className="type-small text-text-muted">Project</span>
          <Select
            label="Project"
            value={projectId}
            onChange={setProjectId}
            options={[{ value: NO_PROJECT, label: "No project" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
            disabled={kind === "chat"}
          />
          <span className="min-w-px flex-1" />
          <span className="type-caption whitespace-pre text-text-faint">{`↵ open  ${IS_MAC ? "⌘" : "Ctrl+"}↵ split`}</span>
        </div>
      </div>
    </Popover>
  );
}

function TargetRow({ computer, selected, sub, onSelect, onOpen }: { computer: StudioComputer; selected: boolean; sub: string; onSelect(): void; onOpen(): void }) {
  const offline = computer.health === "offline";
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-target={computer.slot}
      tabIndex={selected ? 0 : -1}
      disabled={offline}
      onClick={onSelect}
      onDoubleClick={onOpen}
      className={cx("flex h-10 w-full shrink-0 items-center gap-2.5 rounded-md px-2.5 text-left", selected ? "bg-surface-hover" : "hover:bg-surface-hover", offline && "opacity-50")}
    >
      <Icon icon={computerIcon(computer.kind)} size={16} className="shrink-0 text-text-primary" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-small-medium truncate text-text-primary">{computer.label}</span>
        <span className="type-caption truncate text-text-faint">{sub}</span>
      </span>
      {computer.health === "reconnecting" ? <Spinner size={12} /> : offline ? <StatusGlyph status="offline" /> : <Dot tone="done" />}
      <span className="flex size-3.5 shrink-0 items-center justify-center">{selected ? <Icon icon={Check} size={14} className="text-text-primary" /> : null}</span>
    </button>
  );
}
