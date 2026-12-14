import { Menu } from "@base-ui/react/menu";
import { GitBranch, Plus } from "lucide-react";
import { useEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { AgentIcon, agentNames } from "./agent-icon";
import { Kbd } from "./kbd";

export const quickAgents = ["claude", "codex", "antigravity", "pi", "opencode"] as const;
export type MenuAgent = keyof typeof agentNames;
const menuAgents: readonly MenuAgent[] = [
  ...quickAgents,
  ...(Object.keys(agentNames) as MenuAgent[]).filter((id) => !quickAgents.some((quick) => quick === id)),
];

type Installation = { readonly id: string; readonly installed: boolean; readonly version: string | null };
type Action = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly keys?: string;
  readonly note?: string;
  readonly tooltip?: string | undefined;
  readonly run?: (() => void) | undefined;
};

type NewSessionMenuProps = {
  readonly trigger: ReactElement;
  readonly side?: "top" | "bottom";
  readonly align?: "start" | "end";
  readonly target?: string | undefined;
  readonly listAgents: (target: string) => Promise<readonly Installation[]>;
  readonly onTerminal: () => void;
  readonly onAgent: (id: MenuAgent) => void;
  readonly onNewSpace: () => void;
  readonly onNewWorktree?: (() => void) | undefined;
  readonly onOpenWorktree?: (() => void) | undefined;
};

type Load =
  | { readonly state: "loading" | "error" }
  | { readonly state: "ready"; readonly items: readonly Installation[] };

const commonItem =
  "flex h-row w-full cursor-default items-center gap-2.5 rounded-sm px-2.5 text-body outline-none select-none data-highlighted:bg-accent [&_svg]:shrink-0";

const MenuAction = ({ action }: { action: Action }) => (
  <Menu.Item
    disabled={!action.run}
    onClick={action.run}
    title={action.tooltip}
    className={cn(commonItem, "data-disabled:text-muted-foreground")}
  >
    {action.icon}
    <span className="min-w-0 flex-1 truncate">{action.label}</span>
    <span className="shrink-0 text-caption text-muted-foreground">{action.note ?? action.keys}</span>
  </Menu.Item>
);

export const NewTerminalMenuButton = (props: ComponentProps<"button">) => (
  <button
    {...props}
    type="button"
    title="New terminal · ⌘T"
    className="flex h-8 min-w-0 flex-auto items-center justify-center gap-1.25 rounded-sm px-1 text-small whitespace-nowrap text-muted-foreground outline-none hover:bg-sidebar-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
  >
    <AgentIcon size="sm" />
    <span className="min-w-0 truncate">New terminal</span>
    <Kbd>⌘T</Kbd>
  </button>
);

export const NewSessionMenu = ({
  trigger,
  side = "bottom",
  align = "start",
  target,
  listAgents,
  onTerminal,
  onAgent,
  onNewSpace,
  onNewWorktree,
  onOpenWorktree,
}: NewSessionMenuProps) => {
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  useEffect(() => {
    if (!open || !target || load.state !== "loading") return;
    let current = true;
    void listAgents(target).then(
      (items) => {
        if (current) setLoad({ state: "ready", items });
      },
      (error: unknown) => {
        if (!(error instanceof Error)) throw error;
        if (current) setLoad({ state: "error" });
      },
    );
    return () => {
      current = false;
    };
  }, [open, target, load.state, listAgents]);

  const available = target && load.state === "ready" ? load.items : [];
  const byId = new Map(available.map((item) => [item.id, item]));
  const installed = menuAgents.filter((id) => byId.get(id)?.installed);
  const missing = quickAgents.filter((id) => byId.get(id)?.installed === false).slice(0, 2);
  const shown = load.state === "ready" ? [...installed, ...missing] : quickAgents;
  const terminal: Action = { label: "Terminal", icon: <AgentIcon />, keys: "⌘T", run: onTerminal };
  const agents = shown.map((id): Action => {
    const item = byId.get(id);
    const index = installed.indexOf(id);
    const action = { label: agentNames[id], icon: <AgentIcon agent={id} /> };
    if (!item?.installed) return { ...action, ...(item ? { note: "not installed" } : {}) };
    return {
      ...action,
      ...(index < 9 ? { keys: String(index + 1) } : {}),
      tooltip: item.version ?? undefined,
      run: () => onAgent(id),
    };
  });
  const start = (run: () => void) => {
    setOpen(false);
    run();
  };

  useEffect(() => {
    if (!open) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.shiftKey || event.altKey || event.repeat) return;
      const command = event.metaKey !== event.ctrlKey;
      const matching = /^Digit([1-9])$/.exec(event.code);
      const index = matching ? Number(matching[1]) - 1 : -1;
      const run =
        command && event.code === "KeyT"
          ? onTerminal
          : command && event.code === "KeyN"
            ? onNewSpace
            : !event.ctrlKey && !event.metaKey && index >= 0
              ? agents.find((agent) => agent.keys === String(index + 1))?.run
              : undefined;
      if (!run) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      start(run);
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  });

  return (
    <Menu.Root
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (next) setLoad({ state: "loading" });
        setOpen(next);
      }}
    >
      <Menu.Trigger render={trigger} />
      <Menu.Portal>
        <Menu.Positioner side={side} align={align} sideOffset={4} className="z-50 outline-none app-no-drag">
          <Menu.Popup
            className={cn(
              "flex max-h-(--available-height) w-64 origin-(--transform-origin) flex-col overflow-y-auto rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-md outline-none",
              "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
              "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
            )}
          >
            <MenuAction action={terminal} />
            <Menu.Group>
              <Menu.GroupLabel className="mt-1 px-2.5 py-1 text-caption text-muted-foreground">
                Start an agent
              </Menu.GroupLabel>
              {agents.map((action) => (
                <MenuAction key={action.label} action={action} />
              ))}
              {target && load.state === "loading" ? (
                <p role="status" className="px-2.5 py-1 text-caption text-muted-foreground">
                  Checking installed agents…
                </p>
              ) : null}
              {target && load.state === "error" ? (
                <Menu.Item
                  closeOnClick={false}
                  onClick={() => {
                    setLoad({ state: "loading" });
                  }}
                  className={commonItem}
                >
                  Couldn’t check agents · Retry
                </Menu.Item>
              ) : null}
            </Menu.Group>
            <Menu.Separator className="my-1 h-px bg-border" />
            <MenuAction
              action={{ label: "New space", icon: <Plus className="size-4" />, keys: "⌘N", run: onNewSpace }}
            />
            <MenuAction
              action={{ label: "New worktree…", icon: <GitBranch className="size-4" />, run: onNewWorktree }}
            />
            <MenuAction
              action={{ label: "Open worktree…", icon: <GitBranch className="size-4" />, run: onOpenWorktree }}
            />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};
