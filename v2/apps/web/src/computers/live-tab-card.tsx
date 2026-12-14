import { harnessLabel, terminalLabel, terminalTree, type TreeRow } from "@mos/client";
import type { Computer, LiveSpace, LiveTab, LiveTerminal, LiveWorld } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Card } from "@mos/ui/components/card";
import { HarnessIcon } from "@mos/ui/components/harness-icon";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { StatusPill } from "@mos/ui/components/status";
import { Bot, ChevronDown, ChevronRight, Cpu, SquareTerminal, X } from "lucide-react";
import { useState } from "react";

import { harnessOf, home } from "../terminal/facts";
import { EndLive } from "./end-live";
import { LiveTabTitle, type LivePort } from "./live-edits";
import { liveDetail } from "./live-model";

type CardProps = {
  readonly targets: ReadonlyMap<string, string>;
  readonly space: LiveSpace;
  readonly tab: LiveTab;
  readonly name: string;
  readonly computer: Computer;
  readonly port: LivePort | null;
  readonly world: LiveWorld;
  readonly onOpenTab: () => void;
  readonly onOpen: (terminal: LiveTerminal) => void;
};

type BranchProps = Pick<CardProps, "computer" | "world" | "onOpen" | "targets"> & {
  readonly row: TreeRow;
  readonly childrenOf: ReadonlyMap<string, TreeRow[]>;
};

const Branch = ({ row, childrenOf, ...props }: BranchProps) => {
  const { terminal } = row;
  const { computer, world, onOpen } = props;
  const [collapsed, setCollapsed] = useState(false);
  const [ending, setEnding] = useState(false);
  const children = childrenOf.get(terminal.address) ?? [];
  const label = terminalLabel(terminal);
  const harness = harnessOf(terminal.agent?.harness ?? null);
  const { childKind, program, turn } = liveDetail(world, terminal);
  const glyph = harness ? (
    <HarnessIcon harness={harness} />
  ) : terminal.agent ? (
    <Bot />
  ) : childKind === "process" ? (
    <Cpu />
  ) : (
    <SquareTerminal />
  );
  const description = [
    terminal.agent
      ? harnessLabel(terminal.agent.harness)
      : (program ?? (childKind === "process" ? "Process" : "Shell")),
    turn && !terminal.agent?.detail?.startsWith("Turn ") ? `Turn ${turn}` : null,
    terminal.agent?.detail,
    terminal.where,
    terminal.cwd ? home(terminal.cwd) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex min-w-0 flex-col">
      <div className="flex items-center">
        {children.length > 0 ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? "Expand" : "Collapse"} ${label}`}
            title={`${collapsed ? "Expand" : "Collapse"} ${label} · ↵`}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? <ChevronRight /> : <ChevronDown />}
          </Button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <div className="min-w-0 flex-1">
          <ListRow
            icon={glyph}
            label={label}
            title={`${label} · ${terminal.address} · ${description} · ↵`}
            description={terminal.sessionId ? description : `On another computer · ${terminal.address}`}
            disabled={!terminal.sessionId && !props.targets.has(terminal.address)}
            onClick={() => onOpen(terminal)}
            meta={terminal.agent ? <StatusPill status={terminal.agent.state} /> : <span>Running</span>}
            actions={
              terminal.sessionId ? (
                <IconButton size="sm" label={`End ${label}… · ↵`} icon={<X />} onClick={() => setEnding(true)} />
              ) : null
            }
          />
        </div>
      </div>
      {ending ? <EndLive terminal={terminal} computer={computer} cancel={() => setEnding(false)} /> : null}
      {!collapsed && children.length > 0 ? (
        <ul className="ml-2.5 flex flex-col border-l border-border pl-2">
          {children.map((child) => (
            <Branch key={child.terminal.address} row={child} childrenOf={childrenOf} {...props} />
          ))}
        </ul>
      ) : null}
    </li>
  );
};

export const LiveTabCard = ({ tab, space, computer, port, name, world, targets, onOpenTab, onOpen }: CardProps) => {
  const rows = terminalTree(tab, world);
  const roots: TreeRow[] = [];
  const childrenOf = new Map<string, TreeRow[]>();
  for (const row of rows) {
    const parent = row.terminal.parent;
    if (!parent || row.depth === 0) roots.push(row);
    else {
      const children = childrenOf.get(parent) ?? [];
      children.push(row);
      childrenOf.set(parent, children);
    }
  }
  const first = roots.find((row) => row.terminal.sessionId)?.terminal;
  return (
    <Card>
      <header className="mb-2 flex items-center justify-between gap-3">
        <LiveTabTitle name={name} tab={tab} space={space} port={port} terminal={first} />
        <Button onClick={onOpenTab} title="Open tab · ↵" disabled={!first}>
          Open tab
        </Button>
      </header>
      {rows.length === 0 ? (
        <p className="py-2 text-small text-muted-foreground">No running terminals in this tab.</p>
      ) : (
        <ul className="flex flex-col">
          {roots.map((row) => (
            <Branch
              targets={targets}
              key={row.terminal.address}
              row={row}
              computer={computer}
              world={world}
              onOpen={onOpen}
              childrenOf={childrenOf}
            />
          ))}
        </ul>
      )}
    </Card>
  );
};
