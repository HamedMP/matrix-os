import { Terminal } from "lucide-react";
import type { SessionRow } from "@/platform/feature";
import { registry } from "@/platform/registry";
import type { SessionKind } from "./tree";

/**
 * Every registered session source's rows, in feature order. The registry is fixed at
 * build time, so calling each source's hook in a loop keeps a stable hook order.
 */
export function useAllSessionRows(): readonly SessionRow[] {
  return useKindedRows().map((entry) => entry.row);
}

const KIND_BY_SOURCE: Record<string, SessionKind> = { terminals: "terminals", chat: "chats", agents: "agents", swarm: "agents" };

/** Which kind group a source's rows go under. The Figma fixture mixes kinds, told apart by glyph. */
export function kindOf(sourceId: string, row: SessionRow): SessionKind {
  if (sourceId === "studio-figma-fixture") return row.icon === Terminal ? "terminals" : "chats";
  return KIND_BY_SOURCE[sourceId] ?? (sourceId.includes("agent") ? "agents" : sourceId.includes("chat") ? "chats" : "terminals");
}

export interface KindedRow { row: SessionRow; kind: SessionKind }

export function useKindedRows(): readonly KindedRow[] {
  const all: KindedRow[] = [];
  for (const source of registry.sessionSources) for (const row of source.useRows()) all.push({ row, kind: kindOf(source.id, row) });
  return all;
}
