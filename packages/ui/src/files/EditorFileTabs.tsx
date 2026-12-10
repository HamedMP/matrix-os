"use client";

import { FileCode2, X } from "lucide-react";

interface EditorFileTabsProps {
  tabs: readonly { path: string; dirty: boolean; saving?: boolean }[];
  activePath: string | null;
  onSelect(path: string): void;
  onClose(path: string): void;
}

export function EditorFileTabs({ tabs, activePath, onSelect, onClose }: EditorFileTabsProps) {
  return (
    <div role="tablist" aria-label="Open editor files"
      className="flex h-10 shrink-0 items-end gap-1 overflow-x-auto border-b px-2"
      style={{ borderColor: "var(--editor-border, var(--border-subtle))", background: "var(--editor-tab-bar, var(--bg-app))" }}>
      {tabs.map(({ path, dirty, saving }) => {
        const name = path.split("/").at(-1) ?? path;
        const active = path === activePath;
        return (
          <div key={path} className="flex h-8 shrink-0 items-center rounded-t-lg border border-b-0"
            style={{ borderColor: "var(--editor-border, var(--border-subtle))", background: active ? "var(--editor-pad, var(--bg-surface))" : "transparent" }}>
            <button type="button" role="tab" aria-selected={active} aria-label={name} title={path}
              onClick={() => onSelect(path)}
              className="flex h-full max-w-56 items-center gap-2 px-3 text-xs outline-none focus-visible:ring-1 focus-visible:ring-[var(--editor-accent,var(--accent))]"
              style={{ color: active ? "var(--editor-text, var(--text-primary))" : "var(--editor-muted, var(--text-tertiary))" }}>
              <FileCode2 size={13} aria-hidden />
              <span className="truncate">{name}</span>
              {dirty ? <span aria-label="Unsaved" className="size-1.5 shrink-0 rounded-full bg-[var(--editor-accent,var(--accent))]" /> : null}
            </button>
            <button type="button" aria-label={`Close ${name}`} disabled={saving} onClick={() => onClose(path)}
              className="mr-1 flex size-6 items-center justify-center rounded hover:bg-[var(--editor-hover,var(--bg-hover))] disabled:opacity-50"
              style={{ color: "var(--editor-muted, var(--text-tertiary))" }}>
              <X size={12} aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}
