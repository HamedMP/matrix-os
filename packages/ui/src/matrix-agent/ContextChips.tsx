"use client";

import { AppWindow, File, Folder, Globe, Monitor, SquareTerminal, TextSelect, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { activeContext, contextKey, type AgentContextRef } from "./context.js";

const ICON: Record<AgentContextRef["kind"], LucideIcon> = {
  project: Folder, tab: SquareTerminal, computer: Monitor, file: File, selection: TextSelect, app: AppWindow, page: Globe,
};

/** "Context follows what you are looking at" (18.4 callout 3081:33053). A removed chip skips the next message only. */
export function ContextChips({ context, dismissed, onDismiss }: {
  context: readonly AgentContextRef[]; dismissed: readonly string[]; onDismiss: (key: string) => void;
}) {
  const visible = activeContext(context, dismissed);
  if (visible.length === 0) return null;
  return <div className="matrix-agent-context">
    <span className="matrix-agent-context-label">Context</span>
    <ul className="matrix-agent-chips" aria-label="Context for the next message">
      {visible.map((ref) => {
        const Icon = ICON[ref.kind];
        return <li key={contextKey(ref)} className="matrix-agent-chip">
          <Icon size={12} aria-hidden="true" /><span className="truncate">{ref.label}</span>
          <button type="button" aria-label={`Remove ${ref.label} from this message`} className="matrix-agent-chip-remove" onClick={() => onDismiss(contextKey(ref))}><X size={11} aria-hidden="true" /></button>
        </li>;
      })}
    </ul>
  </div>;
}
