"use client";

import { KeyRound, PencilLine, Puzzle, Shield } from "lucide-react";
import { Switch } from "../Switch";
import { iconButton } from "./BrowserToolbar";

/** One browser extension in a computer's profile (spec 2787 B-12). */
export interface BrowserExtension {
  id: string;
  name: string;
  kind: "password" | "blocker" | "other";
  /** Where it is installed: "This computer · personal", "All profiles". */
  scope: string;
  enabled: boolean;
}

export interface BrowserExtensionsSource {
  items: readonly BrowserExtension[];
  onToggle(id: string, enabled: boolean): void;
}

const MUTED = { color: "var(--text-secondary, var(--muted-foreground))" };

/** The Extensions column (Figma 34.14): each extension per computer profile, switched on or off. */
export function BrowserExtensionsPanel({ source }: { source: BrowserExtensionsSource }) {
  return (
    <aside aria-label="Extensions" className="flex w-[380px] shrink-0 flex-col overflow-y-auto border-l"
      style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))", background: "var(--bg-surface, var(--background, #fff))" }}>
      <div className="px-4 pb-3 pt-4">
        <p className="text-[15px] font-semibold">Extensions</p>
        <p className="text-[12px]" style={MUTED}>Per computer profile</p>
      </div>
      <ul>
        {source.items.map((extension) => (
          <li key={extension.id} aria-label={extension.name} className="flex items-center gap-3 border-t px-4 py-3" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
            {extension.kind === "blocker" ? <Shield size={16} aria-hidden="true" className="shrink-0 opacity-70" /> : <KeyRound size={16} aria-hidden="true" className="shrink-0 opacity-70" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{extension.name}</span>
              <span className="block truncate text-[12px]" style={MUTED}>{extension.scope}</span>
            </span>
            <Switch aria-label={extension.name} checked={extension.enabled} onCheckedChange={(enabled) => source.onToggle(extension.id, enabled)} />
          </li>
        ))}
      </ul>
      <p className="border-t px-4 py-3 text-[12px]" style={{ ...MUTED, borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        Agents ask before using saved passwords.
      </p>
    </aside>
  );
}

/** Toolbar tools for 34.14: the Annotate pill and the Extensions toggle; each shows only with its source. */
export function AnnotateAndExtensionsTools({ onAnnotate, extensionsOpen, onToggleExtensions }: {
  onAnnotate?: () => void;
  extensionsOpen?: boolean;
  onToggleExtensions?: () => void;
}) {
  return (
    <>
      {onAnnotate ? (
        <button type="button" onClick={onAnnotate}
          className="inline-flex h-6 items-center rounded-md px-2 text-[12px] font-medium"
          style={{ color: "var(--info-text, #1d4ed8)", background: "color-mix(in srgb, var(--info-text, #1d4ed8) 10%, transparent)" }}>
          Annotate
        </button>
      ) : null}
      {onToggleExtensions ? (
        <button type="button" aria-label="Extensions" aria-pressed={Boolean(extensionsOpen)} className={iconButton} onClick={onToggleExtensions}
          style={extensionsOpen ? { background: "var(--bg-selected, rgba(0,0,0,.08))" } : undefined}>
          <Puzzle size={14} />
        </button>
      ) : null}
    </>
  );
}

/** Where an annotation went (Figma 34.14): a note pill over the page. */
export function AnnotationNotice({ text }: { text: string }) {
  return (
    <div role="status" aria-label="Annotation sent"
      className="pointer-events-none absolute left-8 top-4 z-20 inline-flex max-w-[80%] items-center gap-2 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
      style={{ color: "var(--info-text, #1d4ed8)", borderColor: "var(--info-text, #1d4ed8)", background: "color-mix(in srgb, var(--info-text, #1d4ed8) 8%, var(--bg-surface, #fff))" }}>
      <PencilLine size={13} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{text}</span>
    </div>
  );
}
