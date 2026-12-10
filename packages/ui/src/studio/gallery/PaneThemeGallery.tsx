import { useState } from "react";
import { BUILTIN_TERMINAL_THEMES, terminalThemeCatalog } from "@matrix-os/terminal-themes";
import { TerminalThemeGallery } from "../../terminal-appearance/TerminalThemeGallery.js";
import { closePane, leaves, paneRects, splitPane, type PaneTab } from "../../terminal-pane-tree/index.js";
import { Button } from "../../Button.js";
import { StudioDialog } from "../shell/StudioDialog.js";
import { StudioPaneHeader } from "../shell/StudioPaneHeader.js";
import { ContextMenu } from "../shell/Menu.js";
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
  onEdit(): void;
  onSplit(direction: "right" | "down"): void;
  onClose?: () => void;
}

function GalleryPane({ docs, defaultId, onEdit, onSplit, onClose }: GalleryPaneProps) {
  const agent = docs ? "opencode" : "claude";
  const [title, setTitle] = useState(docs ? "docs-sync · opencode" : "fix-ci · claude");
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
        <StudioPaneHeader title={title} agent={agent} status="working" onRename={setTitle} renameRequest={rename} onClose={onClose}
          path={docs ? "~/matrix-os/docs · This Mac" : "~/matrix-os · Main"}
          computer={{ kind: docs ? "local" : "matrix", name: docs ? "This Mac" : "Main computer", connection: "connected" }} />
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
          const rect = rects.get(pane.id)!;
          return <div key={pane.id} className="st-pane-look-slot" style={{
            left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%`,
          }}>
            <GalleryPane docs={pane.terminal === "docs-sync"} defaultId={defaultId} onEdit={() => setEditing(true)}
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
