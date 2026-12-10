import { useState } from "react";
import { createPortal } from "react-dom";
import { Columns2, Ellipsis, Maximize2, Minimize2, Rows2 } from "lucide-react";
import { IconButton } from "../primitives/IconButton.js";
import { BUILTIN_TERMINAL_THEMES, terminalThemeCatalog } from "@matrix-os/terminal-themes";
import { TerminalThemeGallery } from "../../terminal-appearance/TerminalThemeGallery.js";
import { closePane, leaves, paneRects, splitPane, toggleZoom, type PaneTab } from "../../terminal-pane-tree/index.js";
import { Button } from "../../Button.js";
import { StudioDialog } from "../shell/StudioDialog.js";
import { StudioPaneHeader } from "../shell/StudioPaneHeader.js";
import { ContextMenu, Menu } from "../shell/Menu.js";
import { terminalPaneMenuSections } from "../shell/terminal-pane-menu.js";

const catalog = terminalThemeCatalog();
const choices = BUILTIN_TERMINAL_THEMES.filter(({ id }) => ["paper", "midnight", "high-contrast"].includes(id));
const initialTree: PaneTab = {
  id: "terminal", focus: "docs", zoom: null,
  root: { id: "split", type: "split", axis: "row", ratio: 0.5,
    first: { id: "ci", type: "leaf", terminal: "fix-ci" }, second: { id: "docs", type: "leaf", terminal: "docs-sync" } },
};
const newId = () => crypto.randomUUID();

interface GalleryPaneProps {
  docs: boolean;
  defaultId: string;
  zoomed: boolean;
  onZoom(): void;
  onEdit(): void;
  onSplit(direction: "right" | "down"): void;
  onClose?: () => void;
}

function GalleryPane({ docs, defaultId, zoomed, onZoom, onEdit, onSplit, onClose }: GalleryPaneProps) {
  const agent = docs ? "opencode" : "claude";
  const [title, setTitle] = useState(docs ? "docs-sync · opencode" : "fix-ci · claude");
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  const [rename, setRename] = useState(0);
  const [clear, setClear] = useState(false);
  const [overrideId, setOverrideId] = useState<string | null>(docs ? "paper" : null);
  const defaultLook = catalog.get(defaultId)!;
  const look = catalog.get(overrideId ?? defaultId) ?? defaultLook;
  const menu = terminalPaneMenuSections({
    splitRight: () => onSplit("right"), splitDown: () => onSplit("down"),
    rename: () => setRename(n => n + 1), clearScrollback: () => setClear(true), close: onClose,
    theme: { defaultName: defaultLook.name, choices, overrideId, onSelect: setOverrideId, onEdit },
  });
  return (
    <ContextMenu label="Pane" sections={menu}>
      <section tabIndex={0} aria-label={title} className="st-pane-look-preview" style={{ background: look.background, color: look.foreground }}>
        <StudioPaneHeader controlsRef={setControlsHost} title={title} agent={agent} status="working" onRename={setTitle} renameRequest={rename} onClose={onClose}
          path={docs ? "~/matrix-os/docs · This computer" : "~/matrix-os · Main"}
          computer={{ kind: docs ? "local" : "matrix", name: docs ? "This computer" : "Main computer", connection: "connected" }} />
        {controlsHost && createPortal(<>
          <IconButton icon={Columns2} label="Split right" onClick={() => onSplit("right")} />
          <IconButton icon={Rows2} label="Split down" onClick={() => onSplit("down")} />
          <IconButton icon={zoomed ? Minimize2 : Maximize2} label={zoomed ? "Restore pane" : "Zoom pane"} onClick={onZoom} />
          <Menu label="Pane actions" align="end" sections={menu}
            trigger={<IconButton icon={Ellipsis} label="More pane actions" />} />
        </>, controlsHost)}
        {!clear && <pre aria-label="Terminal output">
          {'$ ' + agent + '\n'}
          {docs ? <><span style={{ color: look.palette.red }}>{'> updating docs/dev/studio.md'}</span>{'\n  + 42 lines  − 6 lines'}</> :
            <><span style={{ color: look.palette.green }}>● Reading tests/gateway/reconnect.test.ts</span>{'\n● Running bun run test --filter reconnect\n'}
              <span style={{ color: look.palette.green }}>{'  ✓ 18 passed'}</span></>}
        </pre>}
      </section>
    </ContextMenu>
  );
}

/** The two visible terminal panes from Figma 3113:59599. Fixture selections stay within this gallery. */
export function PaneThemeGallery() {
  const [tree, setTree] = useState(initialTree);
  const [editing, setEditing] = useState(false);
  const [defaultId, setDefaultId] = useState("matrix-night");
  const panes = leaves(tree.root);
  const rects = paneRects(tree.root);
  return (
    <section aria-label="Per-pane terminal theme">
      <div className="st-pane-look-workspace">
        {panes.map(pane => {
          const zoomed = tree.zoom === pane.id;
          const rect = zoomed ? { x: 0, y: 0, width: 1, height: 1 } : rects.get(pane.id)!;
          return <div key={pane.id} hidden={tree.zoom !== null && !zoomed} className="st-pane-look-slot" style={{
            left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%`,
          }}>
            <GalleryPane docs={pane.terminal === "docs-sync"} defaultId={defaultId} onEdit={() => setEditing(true)}
              zoomed={zoomed} onZoom={() => setTree(current => toggleZoom({ ...current, focus: pane.id }))}
              onSplit={side => setTree(current => splitPane(current, pane.id, side, pane.terminal, newId) ?? current)}
              onClose={panes.length > 1 ? () => setTree(current => closePane(current, pane.id) ?? current) : undefined} />
          </div>;
        })}
      </div>
      {editing && <StudioDialog open title="Edit terminal themes" onClose={() => setEditing(false)}
        footer={<Button tone="studio" onClick={() => setEditing(false)}>Done</Button>}>
        <TerminalThemeGallery themes={BUILTIN_TERMINAL_THEMES} selectedId={defaultId} onSelect={setDefaultId} />
      </StudioDialog>}
    </section>
  );
}
