import { harnessLabel, terminalLabel, terminalTree, type TreeRow } from "@mos/client";
import type { LiveTab, LiveTerminal, LiveWorld } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Card } from "@mos/ui/components/card";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { StatusPill } from "@mos/ui/components/status";
import { Bot, CornerDownRight, Sparkles, SquareTerminal, X } from "lucide-react";

const home = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+/, "~");

const glyph = (terminal: LiveTerminal) => {
  if (!terminal.agent) return <SquareTerminal />;
  return terminal.agent.harness === "codex" ? <Bot /> : <Sparkles />;
};

const detail = (terminal: LiveTerminal) =>
  [
    terminal.agent ? harnessLabel(terminal.agent.harness) : null,
    terminal.agent?.detail,
    terminal.cwd ? home(terminal.cwd) : null,
  ]
    .filter(Boolean)
    .join(" · ");

const indent = ["pl-0", "pl-5", "pl-10", "pl-15", "pl-20"] as const;

type RowProps = {
  readonly row: TreeRow;
  readonly onOpen: (terminal: LiveTerminal) => void;
  readonly onEnd: (terminal: LiveTerminal) => void;
};

const TerminalRow = ({ row, onOpen, onEnd }: RowProps) => {
  const { terminal, depth } = row;
  const label = terminalLabel(terminal);
  return (
    <li className={`flex items-center gap-1 ${indent[Math.min(depth, indent.length - 1)] ?? "pl-0"}`}>
      {depth > 0 ? <CornerDownRight aria-hidden="true" className="size-3.5 shrink-0 text-faint-foreground" /> : null}
      <div className="min-w-0 flex-1">
        <ListRow
          icon={glyph(terminal)}
          label={label}
          description={
            terminal.sessionId ? detail(terminal) || "Terminal" : `On another computer · ${terminal.address}`
          }
          disabled={!terminal.sessionId}
          onClick={() => onOpen(terminal)}
          {...(terminal.agent ? { meta: <StatusPill status={terminal.agent.state} /> } : {})}
          {...(terminal.sessionId
            ? { actions: <IconButton size="sm" label={`End ${label}…`} icon={<X />} onClick={() => onEnd(terminal)} /> }
            : {})}
        />
      </div>
    </li>
  );
};

type CardProps = {
  readonly tab: LiveTab;
  readonly name: string;
  readonly world: LiveWorld;
  readonly onOpenTab: () => void;
  readonly onOpen: (terminal: LiveTerminal) => void;
  readonly onEnd: (terminal: LiveTerminal) => void;
};

export const LiveTabCard = ({ tab, name, world, onOpenTab, onOpen, onEnd }: CardProps) => {
  const rows = terminalTree(tab, world);
  return (
    <Card
      title={name}
      action={
        <Button onClick={onOpenTab} disabled={!rows.some((row) => row.terminal.sessionId)}>
          Open tab
        </Button>
      }
    >
      {rows.length === 0 ? (
        <p className="py-2 text-small text-muted-foreground">No running terminals in this tab.</p>
      ) : (
        <ul className="flex flex-col">
          {rows.map((row) => (
            <TerminalRow key={row.terminal.address} row={row} onOpen={onOpen} onEnd={onEnd} />
          ))}
        </ul>
      )}
    </Card>
  );
};
