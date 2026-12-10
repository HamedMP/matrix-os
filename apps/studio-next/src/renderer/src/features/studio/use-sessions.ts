import { Terminal } from "lucide-react";
import { useMemo } from "react";
import type { SessionRow } from "@/platform/feature";
import { useSessionRows, useSessionRowsBySource } from "@/platform/session-rows";
import type { SessionKind } from "./tree";

/**
 * Every registered session source's rows, in feature order, as the shell gathered them ONCE
 * (`<SessionRowsHost/>`). Never call a source's `useRows()` here: each call repeats its loads.
 */
export function useAllSessionRows(): readonly SessionRow[] {
  return useSessionRows();
}

const KIND_BY_SOURCE: Record<string, SessionKind> = { terminals: "terminals", chat: "chats", agents: "agents", swarm: "agents" };

/** Which kind group a source's rows go under. The Figma fixture mixes kinds, told apart by glyph. */
export function kindOf(sourceId: string, row: SessionRow): SessionKind {
  if (sourceId === "studio-figma-fixture") return row.icon === Terminal ? "terminals" : "chats";
  return KIND_BY_SOURCE[sourceId] ?? (sourceId.includes("agent") ? "agents" : sourceId.includes("chat") ? "chats" : "terminals");
}

export interface KindedRow { row: SessionRow; kind: SessionKind }

export function useKindedRows(): readonly KindedRow[] {
  const bySource = useSessionRowsBySource();
  return useMemo(() => bySource.flatMap(({ sourceId, rows }) => rows.map((row) => ({ row, kind: kindOf(sourceId, row) }))), [bySource]);
}
