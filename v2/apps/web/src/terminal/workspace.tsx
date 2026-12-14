import type { Computer } from "@mos/contracts";
import { IconButton } from "@mos/ui/components/icon-button";
import { Palette } from "lucide-react";
import { useEffect, useState } from "react";

import { plural } from "../labels";
import { LookDialog } from "./look-picker";
import { PaneView } from "./pane-view";
import { releaseActiveWorkspace, setActiveWorkspace } from "./shortcuts";
import { selectedTab, useWorkspace } from "./store";
import { paneTitle } from "./titles";
import { layout, panesOf } from "./tree";

const percent = (value: number) => `${value * 100}%`;

export const TerminalWorkspace = ({ workspaceKey, computer }: { workspaceKey: string; computer: Computer }) => {
  const workspace = useWorkspace(workspaceKey);
  const tab = selectedTab(workspace);
  const [lookOpen, setLookOpen] = useState(false);

  useEffect(() => {
    setActiveWorkspace(workspaceKey);
    return () => releaseActiveWorkspace(workspaceKey);
  }, [workspaceKey]);

  if (!tab) return null;
  const order = panesOf(tab.tree);
  const rects = layout(tab.tree);
  const focusedTitle = paneTitle(workspace.panes[tab.focused]);

  return (
    <div
      className="flex size-full min-h-0 flex-col overflow-hidden"
      onFocusCapture={() => setActiveWorkspace(workspaceKey)}
    >
      <div className="relative min-h-0 flex-1">
        {order.map((paneId) => {
          const pane = workspace.panes[paneId];
          const rect = rects.get(paneId);
          if (!pane || !rect) return null;
          const hidden = tab.zoomed && paneId !== tab.focused;
          const frame = tab.zoomed ? { x: 0, y: 0, width: 1, height: 1 } : rect;
          return (
            <div
              key={paneId}
              hidden={hidden}
              className="absolute p-1"
              style={{
                left: percent(frame.x),
                top: percent(frame.y),
                width: percent(frame.width),
                height: percent(frame.height),
              }}
            >
              <PaneView
                workspaceKey={workspaceKey}
                pane={pane}
                computer={computer}
                focused={paneId === tab.focused}
                zoomed={tab.zoomed}
                paneCount={order.length}
              />
            </div>
          );
        })}
      </div>
      <footer className="flex h-6 shrink-0 items-center gap-6 px-2 text-caption text-faint-foreground tabular-nums select-none">
        <span>⌘D split right</span>
        <span>⌘⇧D split down</span>
        <span>⌘[ ⌘] move focus</span>
        <span>⌘⇧↵ zoom pane</span>
        <span className="flex-1" />
        <span className="truncate">{`${plural(order.length, "pane")} · ${focusedTitle}`}</span>
        <IconButton size="sm" label="Terminal look" icon={<Palette />} onClick={() => setLookOpen(true)} />
      </footer>
      <LookDialog open={lookOpen} onOpenChange={setLookOpen} />
    </div>
  );
};
