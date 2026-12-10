import { FolderOpen, MessageSquare, Terminal } from "lucide-react";
import { Button } from "../../Button.js";
import type { ChecklistFact } from "../model/checklist-facts.js";
import { Kbd } from "../primitives/Kbd.js";
import { studioShortcut } from "../model/shortcuts.js";
import { SetupChecklist, type ChecklistActions } from "./SetupChecklist.js";

export interface StudioHomeProps {
  /** The project or computer the empty Studio is showing. */
  place: string;
  onNewChat: () => void;
  onNewTerminal: () => void;
  onAddProject?: () => void;
  /** Shown above the empty state until every item was observed; omit until first-run state hydrates. */
  checklist?: { facts: readonly ChecklistFact[]; actions?: ChecklistActions };
  /** The keys this host really receives (Web: Alt+Shift+T/N, as the browser keeps Mod+T/N). */
  keys?: { terminal: string; chat: string };
}

/**
 * The Studio with nothing open, shared by Electron and Web. Live Figma 3b.13 `3038:3943` (empty) and
 * 3a.9 `3096:51410` (with the Set up Matrix card above it).
 */
export function StudioHome({ place, onNewChat, onNewTerminal, onAddProject, checklist, keys = { terminal: "Mod+T", chat: "Mod+N" } }: StudioHomeProps) {
  const title = `Nothing open in ${place}`;
  return (
    <div className="st-empty-with-checklist" data-studio-nav="">
      {checklist ? <SetupChecklist facts={checklist.facts} actions={checklist.actions} shortcuts={{ "terminal-opened": keys.terminal }} /> : null}
      <section className="st-empty st-home-empty" data-align="center" aria-label={title}>
        <span className="st-empty-glyph" aria-hidden><Terminal strokeWidth={1.75} /></span>
        <div>
          <h2 className="st-empty-title">{title}</h2>
          <p className="st-empty-desc">Start a chat or terminal.</p>
        </div>
        <div className="st-empty-actions">
          <Button tone="studio" variant="primary" size="md" onClick={onNewChat}><MessageSquare aria-hidden />New chat</Button>
          <Button tone="studio" variant="outline" size="md" onClick={onNewTerminal}><Terminal aria-hidden />New terminal</Button>
        </div>
        {onAddProject ? <Button tone="studio" variant="ghost" size="sm" onClick={onAddProject}><FolderOpen aria-hidden />Add project</Button> : null}
        <p className="st-home-keys">
          <span><Kbd shortcut={keys.terminal} /> terminal</span>
          <span><Kbd shortcut={keys.chat} /> chat</span>
          <span><Kbd shortcut={studioShortcut("studio.palette")} /> everything else</span>
        </p>
      </section>
    </div>
  );
}
