import { z } from "zod/v4";

/**
 * Chat import sources (spec 2793 R-IMP-1, R-IMP-3, R-IMP-7; Figma 3g.7
 * `3049:11861`, 81.10 `3210:185006`). Every row says where it looks or where to
 * export from, and what it found; a missing local source says "Not found on
 * this computer" with the path it looked in. Zero is never shown as success.
 */
export const IMPORT_SOURCE_KINDS = ["chatgpt_export", "claude_export", "gemini_takeout", "codex_local", "claude_local"] as const;
export const ImportSourceKindSchema = z.enum(IMPORT_SOURCE_KINDS);
export type ImportSourceKind = z.infer<typeof ImportSourceKindSchema>;

export type ImportSourceRow =
  | { kind: "chatgpt_export" | "claude_export" | "gemini_takeout"; title: string; detail: string; action: "upload"; enabled: boolean }
  | { kind: "codex_local" | "claude_local"; title: string; detail: string; action: "import"; state: "counting" | "found" | "not_found" | "unavailable"; count?: number }
  | { kind: "codex_local" | "claude_local"; title: string; detail: string; action: "none"; state: "desktop_only" };

export const LOCAL_SOURCE_PATHS: Record<"codex_local" | "claude_local", string> = {
  codex_local: "~/.codex",
  claude_local: "~/.claude",
};

const numberFormat = new Intl.NumberFormat("en-US");

/**
 * Rows for 3g.7/81.10. `discovery` is the desktop's local discovery (null on
 * the web, where browsers cannot read `~/.codex`). Export uploads are offered
 * only for the export kinds that work (D2: ChatGPT); the others say "coming soon".
 */
export type ExportSourceKind = "chatgpt_export" | "claude_export" | "gemini_takeout";

export function deriveImportSources(input: {
  discovery: { loading: boolean; error: boolean; counts: Partial<Record<"codex" | "claude", number>> } | null;
  /** `true` enables every export kind; a list enables only those kinds. */
  exportsEnabled: boolean | readonly ExportSourceKind[];
  deviceLabel?: string;
}): ImportSourceRow[] {
  const device = input.deviceLabel ?? "this computer";
  const enabled = (kind: ExportSourceKind) => input.exportsEnabled === true || (Array.isArray(input.exportsEnabled) && input.exportsEnabled.includes(kind));
  const exportRow = (kind: ExportSourceKind, title: string, detail: string): ImportSourceRow => ({
    kind, title, detail: enabled(kind) ? detail : `${detail} · coming soon`, action: "upload", enabled: enabled(kind),
  });
  const rows: ImportSourceRow[] = [
    exportRow("chatgpt_export", "ChatGPT export", "Upload the .zip from Settings → Data controls → Export data"),
    exportRow("claude_export", "Claude export", "Upload conversations.json or the .zip from Settings → Privacy → Export data"),
    exportRow("gemini_takeout", "Gemini (Google Takeout)", "Upload the Takeout .zip with Gemini Apps selected (My Activity format: JSON)"),
  ];
  for (const [kind, harness, label] of [["codex_local", "codex", "Codex"], ["claude_local", "claude", "Claude Code"]] as const) {
    const path = LOCAL_SOURCE_PATHS[kind];
    const title = `${label} sessions on ${device}`;
    if (!input.discovery) {
      rows.push({ kind, title: `${label} sessions`, detail: "Open the Matrix desktop app to import them, or use matrix chats import", action: "none", state: "desktop_only" });
      continue;
    }
    if (input.discovery.loading) {
      rows.push({ kind, title, detail: `Looking in ${path}…`, action: "import", state: "counting" });
      continue;
    }
    if (input.discovery.error) {
      rows.push({ kind, title, detail: `Couldn't read ${path}. Try again.`, action: "import", state: "unavailable" });
      continue;
    }
    const count = input.discovery.counts[harness] ?? 0;
    rows.push(count > 0
      ? { kind, title, detail: `Found ${numberFormat.format(count)} session${count === 1 ? "" : "s"} in ${path}`, action: "import", state: "found", count }
      : { kind, title, detail: `Not found on this computer · looks in ${path}`, action: "import", state: "not_found", count: 0 });
  }
  return rows;
}

export const IMPORT_MAIN_COMPUTER_NOTE = "Imports go to your Main computer only. Nothing is shared.";
