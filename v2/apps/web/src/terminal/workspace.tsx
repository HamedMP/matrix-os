import type { Computer } from "@mos/contracts";
import { SplitDivider } from "@mos/ui/components/split-divider";
import { useEffect, useState } from "react";

import { TerminalBreadcrumb } from "./breadcrumb";
import { PaneView } from "./pane-view";
import { releaseActiveWorkspace, setActiveWorkspace } from "./shortcuts";
import { resizeSplit, selectedTab, useWorkspace, type Tab, type Workspace } from "./store";
import { dividers, layout, panesOf, ratioLimits, resize } from "./tree";

const percent = (value: number) => `${value * 100}%`;

type Preview = { readonly path: string; readonly ratio: number } | null;

type TabLayerProps = {
  readonly workspaceKey: string;
  readonly computer: Computer;
  readonly workspace: Workspace;
  readonly tab: Tab;
  readonly active: boolean;
};

const TabLayer = ({ workspaceKey, computer, workspace, tab, active }: TabLayerProps) => {
  const [preview, setPreview] = useState<Preview>(null);
  const tree = preview ? resize(tab.tree, preview.path, preview.ratio) : tab.tree;
  const order = panesOf(tree);
  const rects = layout(tree);
  const splits = tab.zoomed ? [] : dividers(tree);

  return (
    <div className="absolute inset-0" hidden={!active} data-resizing={preview ? "" : undefined}>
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
              computer={computer}
              pane={pane}
              focused={active && paneId === tab.focused}
              zoomed={tab.zoomed}
              paneCount={order.length}
            />
          </div>
        );
      })}
      {splits.map((split) => {
        const across = split.direction === "right";
        const style = across
          ? {
              left: percent(split.area.x + split.area.width * split.ratio),
              top: percent(split.area.y),
              height: percent(split.area.height),
            }
          : {
              top: percent(split.area.y + split.area.height * split.ratio),
              left: percent(split.area.x),
              width: percent(split.area.width),
            };
        return (
          <SplitDivider
            key={split.path || "root"}
            label={across ? "Resize panes left and right" : "Resize panes up and down"}
            direction={split.direction}
            ratio={split.ratio}
            span={across ? split.area.width : split.area.height}
            min={ratioLimits.min}
            max={ratioLimits.max}
            style={style}
            onPreview={(ratio) => setPreview({ path: split.path, ratio })}
            onCommit={(ratio) => {
              setPreview(null);
              resizeSplit(workspaceKey, tab.id, split.path, ratio);
            }}
          />
        );
      })}
    </div>
  );
};

export const TerminalWorkspace = ({ workspaceKey, computer }: { workspaceKey: string; computer: Computer }) => {
  const workspace = useWorkspace(workspaceKey);
  const tab = selectedTab(workspace);

  useEffect(() => {
    setActiveWorkspace(workspaceKey);
    return () => releaseActiveWorkspace(workspaceKey);
  }, [workspaceKey]);

  if (!tab) return null;

  return (
    <div
      className="flex size-full min-h-0 flex-col overflow-hidden"
      onFocusCapture={() => setActiveWorkspace(workspaceKey)}
    >
      <TerminalBreadcrumb computer={computer} pane={workspace.panes[tab.focused]} />
      <div className="relative mx-1 mb-1 min-h-0 flex-1">
        {workspace.tabs.map((entry) => (
          <TabLayer
            key={entry.id}
            workspaceKey={workspaceKey}
            computer={computer}
            workspace={workspace}
            tab={entry}
            active={entry.id === tab.id}
          />
        ))}
      </div>
    </div>
  );
};
