"use client";

/**
 * Conversation (spec 2797 → Composer): every turn on the open view, oldest
 * first: the owner's words, then what Matrix did or said, in full. Opened
 * from the system button; drawn by the host, never by a view.
 */
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "../../lib/hugeicons";
import { listConversation, type ConversationTurn } from "./conversation-client";

const LOAD_FAILED = "Matrix could not load this conversation.";
const STATUS_NOTE: Partial<Record<ConversationTurn["status"], string>> = {
  running: "Working on it",
  waiting: "Waiting for your answer",
  stopped: "Stopped",
};

export interface ConversationProps {
  gatewayUrl: string;
  viewId: string;
  onClose(): void;
}

export function Conversation({ gatewayUrl, viewId, onClose }: ConversationProps) {
  const turns = useQuery({ queryKey: ["blackboard", "conversation", gatewayUrl, viewId], queryFn: () => listConversation(gatewayUrl, viewId), staleTime: 0 });
  const entries = turns.data ?? [];
  return (
    <dialog open aria-label="Conversation" className="bb-versions" data-host-surface="conversation" onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <header className="bb-versions-head">
        <h2>Conversation</h2>
        <button type="button" className="bb-icon-button" aria-label="Close conversation" onClick={onClose}>
          <XIcon size={16} aria-hidden />
        </button>
      </header>
      {turns.isError ? <p role="alert" className="bb-versions-note" data-tone="error">{LOAD_FAILED}</p> : null}
      {turns.isSuccess && entries.length === 0 ? <p className="bb-versions-note">Nothing asked on this view yet.</p> : null}
      <ol className="bb-convo" aria-busy={turns.isPending}>
        {entries.map((turn) => (
          <li key={turn.id} className="bb-convo-turn">
            <p className="bb-convo-owner">{turn.prompt}</p>
            <p className="bb-convo-matrix" data-tone={turn.status === "failed" ? "error" : undefined}>
              {turn.outcome ?? STATUS_NOTE[turn.status] ?? "No answer"}
            </p>
            <span className="bb-version-meta">{turn.when}</span>
          </li>
        ))}
      </ol>
    </dialog>
  );
}

export function ConversationPanel({ viewId, open, ...props }: Omit<ConversationProps, "viewId"> & { viewId: string | null; open: boolean }) {
  if (!open || !viewId) return null;
  return <Conversation {...props} viewId={viewId} />;
}
