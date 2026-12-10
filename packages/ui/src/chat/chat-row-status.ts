import { chatNavigationFailureReason, type CanonicalChatNavigationFailure, type CanonicalChatReadState, type CanonicalChatRecord } from "@matrix-os/contracts";
import type { StudioStatusKind } from "../studio/icon-map.js";

/** Chat row status for WS-3's sidebar, tabs and WS-4's inbox (spec 2783 "Liveness"). */
export type ChatRowStatusKind = "working" | "needs_you" | "failed" | "idle";
export interface ChatRowStatus { kind: ChatRowStatusKind; updatedAt: string; stale: boolean }

/** A status dot older than this without an update is shown as stale, never as fresh. */
export const CHAT_ROW_STATUS_STALE_MS = 60_000;

/** What a row status needs: the chat (attention) and its active run. Chat records and navigation records both fit. */
export interface ChatRowStatusSource {
  chat: Pick<CanonicalChatRecord["chat"], "attention" | "updatedAt">;
  /** Only its presence matters: a run is in progress. */
  activeRun?: object | null;
}

export function chatRowStatusKind(record: ChatRowStatusSource): ChatRowStatusKind {
  const attention = record.chat.attention;
  if (attention === "approval_required" || attention === "input_required") return "needs_you";
  if (attention === "failed") return "failed";
  if (record.activeRun) return "working";
  return "idle";
}

/**
 * `updatedAt` is when this status was last confirmed by the server (the chat row's `updatedAt`, or a later
 * stream heartbeat the caller observed). Only live states go stale: an idle row has nothing to refresh.
 */
export function chatRowStatus(record: CanonicalChatRecord, now: number, confirmedAt?: string): ChatRowStatus {
  const kind = chatRowStatusKind(record);
  const updatedAt = confirmedAt && Date.parse(confirmedAt) > Date.parse(record.chat.updatedAt) ? confirmedAt : record.chat.updatedAt;
  const age = now - Date.parse(updatedAt);
  return { kind, updatedAt, stale: kind !== "idle" && Number.isFinite(age) && age > CHAT_ROW_STATUS_STALE_MS };
}

export function chatRowStatusLabel(status: ChatRowStatus): string {
  const base = status.kind === "needs_you" ? "Needs you" : status.kind === "working" ? "Working" : status.kind === "failed" ? "Failed" : "Idle";
  return status.stale ? `${base} · not updated recently` : base;
}

/**
 * The Studio sidebar's status for a chat row (Figma 3b.2): the live kinds above, plus "done" for a chat whose
 * reply has not been seen yet. Shared by Web and Electron so both read a chat the same way.
 */
export function chatRowStudioStatus(record: ChatRowStatusSource, readState?: CanonicalChatReadState): StudioStatusKind {
  const kind = chatRowStatusKind(record);
  if (kind === "needs_you") return "needs-you";
  if (kind !== "idle") return kind;
  return readState?.unread ? "done" : "idle";
}

/**
 * A chat row's Inbox failure line (Figma 97.9) from its navigation record's latest-run failure: reviewed app copy only,
 * the generic line for an unknown code or odd summary, undefined when the latest run did not fail. Shared by Web and
 * Electron.
 */
export function chatRowFailureReason(record: { lastFailure?: CanonicalChatNavigationFailure | null }): string | undefined {
  return chatNavigationFailureReason(record.lastFailure);
}
