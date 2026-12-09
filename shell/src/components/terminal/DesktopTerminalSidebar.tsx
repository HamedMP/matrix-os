"use client";

import type { ReactNode } from "react";
import { PlusIcon, SquareTerminalIcon, Trash2Icon } from "@/lib/hugeicons";
import { ProjectSharing } from "@/components/projects/ProjectSharing";
import { getShellVisualStatus, TERMINAL_STATUS_LABEL, SHELL_WAITING_STATUS_DOT_STYLE, type ShellSessionSummary } from "./terminal-session-state";

type ShellVisualStatus = ReturnType<typeof getShellVisualStatus>;
/** Waiting and finished stand out; running and live idle shells keep the active stripe. */
function statusDotColor(status: ShellVisualStatus, live: boolean): string {
  if (status === "waiting") return SHELL_WAITING_STATUS_DOT_STYLE.background;
  if (status === "finished") return "#3BA55D";
  if (status === "running" || live) return "var(--terminal-drawer-selected-stripe)";
  return "var(--terminal-drawer-muted)";
}
import { ThemePickerButton } from "./TerminalThemePicker";
import { TerminalThemeFooterControl } from "./TerminalAccountAppearance";

export function DesktopTerminalSidebar({
  sessions,
  selectedName,
  creating,
  onCreate,
  onOpen,
  onDelete,
  extra,
}: {
  sessions: ShellSessionSummary[];
  selectedName: string | null;
  creating: boolean;
  onCreate: () => void;
  onOpen: (shell: ShellSessionSummary) => void;
  onDelete: (shell: ShellSessionSummary, anchor: HTMLButtonElement) => void;
  /** Groups shown after the sessions, such as Herdr sessions. */
  extra?: ReactNode;
}) {
  // Same grouping as the Canvas sidebar. Project headers carry the project share
  // control, which Web Desktop could not reach at all (#1798). They appear only
  // when a named project exists, so a member who only uses "main" sees no change.
  const groups = Object.entries(Object.groupBy(sessions, (shell) => shell.project || "main"));
  const grouped = groups.some(([project]) => project !== "main");
  const renderShell = (shell: ShellSessionSummary) => {
    const selected = selectedName === shell.name;
    const visualStatus = getShellVisualStatus(shell);
    return (
      <li
        key={shell.name}
        className="group relative border-b"
        style={{ borderColor: "var(--terminal-drawer-border)" }}
      >
        <button
          type="button"
          aria-label={`Open ${shell.name}`}
          aria-current={selected || undefined}
          data-session-name={shell.name}
          className="flex min-h-12 w-full items-center gap-2 px-4 pr-12 text-left transition-colors hover:bg-[var(--terminal-drawer-card-bg)]"
          style={{ background: selected ? "var(--terminal-drawer-card-selected-bg)" : "transparent" }}
          onClick={() => onOpen(shell)}
        >
          <span
            className="size-2.5 shrink-0 rounded-full"
            data-agent-status={visualStatus}
            title={TERMINAL_STATUS_LABEL[visualStatus]}
            style={{ background: statusDotColor(visualStatus, shell.status === "active") }}
          />
          <span className="min-w-0 flex-1 truncate text-sm">{shell.subtitle?.trim() || shell.name}</span>
        </button>
        <button
          type="button"
          aria-label={`Delete ${shell.name}`}
          className="absolute right-3 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md opacity-0 transition-opacity hover:bg-[var(--terminal-drawer-action-bg)] focus-visible:opacity-100 group-hover:opacity-100"
          style={{ color: "var(--terminal-drawer-destructive-fg)" }}
          onClick={(event) => onDelete(shell, event.currentTarget)}
        >
          <Trash2Icon className="size-3.5" aria-hidden="true" />
        </button>
      </li>
    );
  };

  return (
    <aside
      data-testid="terminal-sidebar-shell"
      data-terminal-sidebar-shell
      data-terminal-sidebar-variant="desktop"
      className="flex h-full w-[280px] min-w-[200px] max-w-[280px] shrink-0 flex-col overflow-hidden border-r"
      style={{
        background: "var(--terminal-drawer-bg)",
        borderColor: "var(--terminal-drawer-border)",
        color: "var(--terminal-drawer-fg)",
      }}
    >
      <header
        className="flex h-12 shrink-0 items-center justify-between border-b px-4"
        style={{ borderColor: "var(--terminal-drawer-border)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <SquareTerminalIcon className="size-4 shrink-0" aria-hidden="true" />
          <h1 className="truncate text-sm font-medium tracking-[-0.02em]">Terminal</h1>
        </div>
        <button
          type="button"
          aria-label="New shell session"
          disabled={creating}
          className="flex size-7 items-center justify-center rounded-lg transition-transform hover:scale-[1.03] active:scale-95 disabled:opacity-50"
          style={{
            background: "var(--terminal-drawer-primary-button-bg)",
            color: "var(--terminal-drawer-primary-button-fg)",
          }}
          onClick={onCreate}
        >
          <PlusIcon className="size-4" aria-hidden="true" />
        </button>
      </header>

      <ul aria-label="Terminal sessions" className="min-h-0 flex-1 overflow-y-auto">
        {grouped ? groups.map(([project, projectShells]) => (
          <li key={`project-${project}`} data-terminal-project-group={project}>
            <div
              className="flex items-center justify-between gap-2 px-4 pb-1 pt-3 text-[11px] font-bold uppercase tracking-[0.04em]"
              style={{ color: "var(--terminal-drawer-subtle)" }}
            >
              <span className="min-w-0 truncate">{project === "main" ? "Main" : project}</span>
              {project !== "main" ? <ProjectSharing projectId={project} projectName={project} /> : null}
            </div>
            <ul aria-label={`${project === "main" ? "Main" : project} sessions`}>
              {(projectShells ?? []).map(renderShell)}
            </ul>
          </li>
        )) : sessions.map(renderShell)}
      </ul>
      {extra}

      <footer
        className="shrink-0 border-t p-3"
        style={{ borderColor: "var(--terminal-drawer-border)" }}
      >
        <TerminalThemeFooterControl fallback={<ThemePickerButton mobile={false} menuPlacement="above-start" />} />
      </footer>
    </aside>
  );
}
