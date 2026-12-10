import { Archive, ArchiveRestore, Clock, Sun } from "lucide-react";
import type { AttentionItemRef } from "@matrix-os/contracts/studio";
import { snoozePresets } from "../model/attention-snooze.js";
import { registerSidebarRowMenu, sidebarRowMenus, type RowMenuContext } from "../registry/registries.js";
import { runAttentionAction, type AttentionNotify, type AttentionWriter } from "./attention-actions.js";

/**
 * Attention row menu entries (attention-shelves spec) on terminal, agent and chat rows, both hosts: Snooze ▸ presets,
 * Wake (on a snoozed row, e.g. a pinned one), Archive / Unarchive. They show only while a live attention source is
 * bound (`useStudioAttention` binds it), so a signed-out host has none. Owner-scoped items; nothing is reported.
 */

export interface AttentionRowMenuBinding extends AttentionWriter {
  /** The row's attention item and its placement, or null when it has none. */
  resolve(ctx: RowMenuContext): { ref: AttentionItemRef; snoozed: boolean; archived: boolean } | null;
  notify?: AttentionNotify;
}

let binding: AttentionRowMenuBinding | null = null;
const ROW_KINDS = ["session", "chat"] as const;

/** WS-4's own Archive (stop and archive an agent session) already covers that row: no second "Archive" there. */
const agentsArchiveCovers = (ctx: RowMenuContext) => sidebarRowMenus.get("agents.session.archive")?.when?.(ctx) === true;

const resolved = (ctx: RowMenuContext) => binding?.resolve(ctx) ?? null;
const act = (ctx: RowMenuContext, action: Parameters<AttentionWriter["set"]>[1]) => {
  const current = binding;
  const target = current?.resolve(ctx);
  if (current && target) void runAttentionAction(current, target.ref, action, current.notify);
};

/** Registers the entries once (idempotent). */
export function registerAttentionRowMenu(): void {
  if (sidebarRowMenus.get("attention.snooze")) return;
  registerSidebarRowMenu({
    id: "attention.snooze", rowKinds: ROW_KINDS, group: "place", order: 40, label: "Snooze", icon: Clock,
    when: (ctx) => { const item = resolved(ctx); return Boolean(item && !item.snoozed && !item.archived); },
    children: () => snoozePresets(Date.now()).map((preset) => ({ id: preset.id, label: preset.label, run: (ctx) => act(ctx, { type: "snooze", until: preset.until }) })),
  });
  registerSidebarRowMenu({
    id: "attention.wake", rowKinds: ROW_KINDS, group: "place", order: 41, label: "Wake", icon: Sun,
    when: (ctx) => Boolean(resolved(ctx)?.snoozed && !resolved(ctx)?.archived),
    run: (ctx) => act(ctx, { type: "wake" }),
  });
  registerSidebarRowMenu({
    id: "attention.archive", rowKinds: ROW_KINDS, group: "place", order: 42, label: "Archive", icon: Archive,
    when: (ctx) => { const item = resolved(ctx); return Boolean(item && !item.archived && !agentsArchiveCovers(ctx)); },
    run: (ctx) => act(ctx, { type: "archive" }),
  });
  registerSidebarRowMenu({
    id: "attention.unarchive", rowKinds: ROW_KINDS, group: "place", order: 43, label: "Unarchive", icon: ArchiveRestore,
    when: (ctx) => Boolean(resolved(ctx)?.archived),
    run: (ctx) => act(ctx, { type: "unarchive" }),
  });
}

/** Binds the live attention source (one host at a time); returns the unbind function. */
export function bindAttentionRowMenu(next: AttentionRowMenuBinding): () => void {
  registerAttentionRowMenu();
  binding = next;
  return () => { if (binding === next) binding = null; };
}
