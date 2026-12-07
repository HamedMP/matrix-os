// Small shared Studio pieces. Visual recipes (status glyphs, rail tile, project
// badge) are ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.):
// StatusIndicator.tsx, AgentWorkingSpinner.tsx, AppRailButton.tsx.
// See THIRD_PARTY_NOTICES.md.
import type { ReactNode } from "react";
import { MessageCircleQuestion } from "lucide-react";
import type { ShellVisualStatus } from "../../stores/shell-sessions";
import { STATUS_LABEL } from "./studio-model";

export const ICON_STROKE = 1.75;

export function StatusGlyph({ status }: { status: ShellVisualStatus }) {
  return (
    <span className="studio-glyph" data-status={status} role="img" aria-label={STATUS_LABEL[status]} title={STATUS_LABEL[status]}>
      {status === "running" ? <span className="studio-spinner" />
        : status === "waiting" ? <MessageCircleQuestion size={12} strokeWidth={2} className="studio-glyph-question" aria-hidden />
          : <span className="studio-dot" />}
    </span>
  );
}

export function RailButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="studio-rail-button" data-active={active || undefined} aria-label={label} title={label}
      aria-current={active ? "page" : undefined} onClick={onClick}>
      {children}
    </button>
  );
}

export function ProjectBadge({ name, hue }: { name: string; hue: number }) {
  return (
    <span className="studio-project-badge" style={{ ["--badge-h" as string]: String(hue) }} aria-hidden>
      {name.trim().slice(0, 1).toUpperCase() || "?"}
    </span>
  );
}

export function KeyCaps({ keys }: { keys: string[] }) {
  return (
    <span className="studio-keycaps" aria-hidden>
      {keys.map((k) => <kbd key={k}>{k}</kbd>)}
    </span>
  );
}
