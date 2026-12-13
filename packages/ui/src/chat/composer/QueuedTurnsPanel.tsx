import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { Cancel01Icon, GripVerticalIcon, PencilIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRef, useState, type DragEvent, type KeyboardEvent } from "react";

import { hasChatMentionParts } from "../../chat-agents/mentions.js";
import { SubmittedBotAnswers, isBotAnswerContinuation } from "../../chat-agents/bots/SubmittedBotAnswers.js";
import "./chat-steer-queue.css";
import { isPrivateAutomationRequest } from "../scheduled-message.js";

function isManualQueueRow(turn: CanonicalChatQueuedTurn): boolean {
  return !isBotAnswerContinuation(turn) && !isPrivateAutomationRequest(turn.chatId, turn.clientRequestId);
}

/** The row names the turn by its text when it has any; an edited turn keeps its references ahead of its text. */
function queuedTurnLabel(turn: CanonicalChatQueuedTurn): string {
  const text = turn.parts.find((part) => part.type === "text" && part.text.trim());
  if (text?.type === "text") return text.text.trim();
  for (const part of turn.parts) {
    if (part.type === "attachment_reference") return part.label;
    if (part.type === "resource_reference") return part.resource.label;
    if (part.type === "invocation_reference") return part.invocation.invocation;
  }
  return "Queued message";
}

export type QueuedTurnAction = "move" | "cancel" | "steer";

/**
 * Queued turns attached above the Chat composer, shared by Web and Electron
 * Desktop. Edit and drag reorder render only for hosts that pass their handler.
 * Figma 5.12 `3067:22142`: no ⋯ menu; Edit is a direct pencil button before
 * Steer now, revealed on row hover or keyboard focus within the row.
 */
export function QueuedTurnsPanel({
  turns,
  disabled = false,
  canSteer = false,
  canEdit = true,
  pendingAction = null,
  editingQueuedTurnId = null,
  onSteer,
  onEdit,
  onReorder,
  onCancel,
}: {
  turns: CanonicalChatQueuedTurn[];
  disabled?: boolean;
  canSteer?: boolean;
  canEdit?: boolean;
  pendingAction?: { queuedTurnId: string; action: QueuedTurnAction } | null;
  editingQueuedTurnId?: string | null;
  onSteer: (queuedTurnId: string) => void;
  onEdit?: (queuedTurnId: string) => void;
  onReorder?: (queuedTurnIds: string[], movedQueuedTurnId: string) => void;
  onCancel: (queuedTurnId: string) => void;
}) {
  // Only drag handlers read the dragged row, so it needs no re-render.
  const draggedTurnId = useRef<string | null>(null);
  const [dragTargetId, setDragTargetId] = useState<string | null>(null);
  if (turns.length === 0) return null;
  const answers = turns.filter(isBotAnswerContinuation);
  const ordered = turns.filter(isManualQueueRow).sort((left, right) => left.position - right.position);
  if (!ordered.length) return <SubmittedBotAnswers turns={answers} onCancel={onCancel} disabled={disabled || pendingAction !== null} />;

  const reorder = (queuedTurnId: string, targetTurnId: string) => {
    const currentIndex = ordered.findIndex((turn) => turn.id === queuedTurnId);
    const targetIndex = ordered.findIndex((turn) => turn.id === targetTurnId);
    if (currentIndex < 0 || targetIndex < 0 || currentIndex === targetIndex) return;
    const next = [...ordered];
    const [moved] = next.splice(currentIndex, 1);
    if (!moved) return;
    next.splice(targetIndex, 0, moved);
    let index = 0;
    const all = [...turns].sort((left, right) => left.position - right.position);
    onReorder?.(all.map(turn => isManualQueueRow(turn) ? next[index++]!.id : turn.id), queuedTurnId);
  };

  const keyboardReorder = (
    event: KeyboardEvent<HTMLButtonElement>,
    queuedTurnId: string,
    index: number,
  ) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const target = ordered[index + (event.key === "ArrowUp" ? -1 : 1)];
    if (!target) return;
    event.preventDefault();
    reorder(queuedTurnId, target.id);
  };

  return (
    <>
    <SubmittedBotAnswers turns={answers} onCancel={onCancel} disabled={disabled || pendingAction !== null} />
    <section
      aria-label="Queued turns"
      data-attached-to-composer="true"
      data-queue-card-style="codex"
      data-queue-density="compact"
      className="st-queue relative z-0 mx-3 -mb-2 overflow-hidden rounded-[18px] border pb-2"
      style={{
        borderColor: "var(--border-default)",
        background: "color-mix(in srgb, var(--bg-surface) 82%, var(--bg-sunken))",
        boxShadow: "var(--shadow-1)",
      }}
    >
      {/* 5.12 head, shown in Studio only (chat-steer-queue.css). */}
      <p className="st-queue-head"><span>Queued after this turn</span><span className="st-queue-count">{ordered.length}</span></p>
      <ol className="st-queue-list divide-y" style={{ borderColor: "var(--border-subtle)" }}>
        {ordered.map((turn, index) => {
          const label = queuedTurnLabel(turn);
          const editing = editingQueuedTurnId === turn.id;
          const steering = pendingAction?.queuedTurnId === turn.id && pendingAction.action === "steer";
          const rowDisabled = disabled || pendingAction !== null || editing;
          return (
            <li
              key={turn.id}
              data-drag-target={dragTargetId === turn.id ? "true" : undefined}
              className="st-queue-row group/queue-row flex min-h-10 min-w-0 items-center gap-2 px-3 py-1.5 transition-colors data-[drag-target=true]:bg-[var(--bg-hover)]"
              onDragOver={(event: DragEvent<HTMLLIElement>) => {
                if (!onReorder || !draggedTurnId.current || draggedTurnId.current === turn.id || rowDisabled) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDragTargetId(turn.id);
              }}
              onDrop={(event: DragEvent<HTMLLIElement>) => {
                event.preventDefault();
                if (draggedTurnId.current && !rowDisabled) reorder(draggedTurnId.current, turn.id);
                draggedTurnId.current = null;
                setDragTargetId(null);
              }}
            >
              {onReorder ? <button
                type="button"
                draggable={!rowDisabled}
                aria-label={`Reorder ${label}`}
                disabled={rowDisabled}
                className="st-queue-grip flex size-7 shrink-0 cursor-grab items-center justify-center rounded-md outline-none hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] active:cursor-grabbing disabled:cursor-default disabled:opacity-35"
                style={{ color: "var(--text-tertiary)" }}
                onKeyDown={(event) => keyboardReorder(event, turn.id, index)}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", turn.id);
                  draggedTurnId.current = turn.id;
                }}
                onDragEnd={() => {
                  draggedTurnId.current = null;
                  setDragTargetId(null);
                }}
              >
                <HugeiconsIcon icon={GripVerticalIcon} size={16} strokeWidth={1.5} aria-hidden />
              </button> : null}
              <span className="st-queue-label min-w-0 flex-1 truncate text-[14px] font-medium leading-5" style={{ color: "var(--text-primary)" }}>
                {label}
              </span>
              <div className="relative flex shrink-0 items-center gap-1">
                {/* Figma 5.12: at rest the row is handle · label · Steer now · ×; Edit shows on hover or keyboard focus.
                    It sits just left of Steer now, over the row's spacer, so revealing it never moves the row. */}
                {onEdit ? <button
                  type="button"
                  aria-label="Edit queued message"
                  data-reveal="hover-or-focus"
                  disabled={rowDisabled || !canEdit}
                  className="st-queue-icon st-queue-edit absolute right-full mr-1 flex size-7 items-center justify-center rounded-lg opacity-0 outline-none transition-opacity hover:bg-[var(--bg-hover)] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--accent)] group-hover/queue-row:opacity-100 group-focus-within/queue-row:opacity-100 disabled:!opacity-0 motion-reduce:transition-none"
                  style={{ color: "var(--text-tertiary)", background: "var(--chat-prompt-surface, var(--bg-surface))" }}
                  onClick={() => onEdit(turn.id)}
                >
                  <HugeiconsIcon icon={PencilIcon} size={14} strokeWidth={1.5} aria-hidden />
                </button> : null}
                <button
                  type="button"
                  aria-label={`${steering ? "Steering" : "Steer"} ${label}`}
                  disabled={rowDisabled || !canSteer || hasChatMentionParts(turn.parts)}
                  className="st-queue-steer h-7 rounded-lg px-2 text-[13px] font-medium outline-none hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-40"
                  style={{ color: "var(--text-secondary)" }}
                  onClick={() => onSteer(turn.id)}
                >
                  {steering ? "Steering…" : "Steer now"}
                </button>
                <button
                  type="button"
                  aria-label={`Cancel ${label}`}
                  disabled={rowDisabled}
                  className="st-queue-icon flex size-7 items-center justify-center rounded-lg outline-none hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-35"
                  style={{ color: "var(--text-tertiary)" }}
                  onClick={() => onCancel(turn.id)}
                >
                  <HugeiconsIcon icon={Cancel01Icon} size={15} strokeWidth={1.5} aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
    </>
  );
}
