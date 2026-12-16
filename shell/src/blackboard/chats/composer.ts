/**
 * The composer's props while a Chat is its input (spec 2797 → `kind: chat`
 * views: the composer replaces `ChatInput.tsx` as the thread's input). The
 * Chat shows as the composer's context; clearing it goes back to talking to
 * Matrix. Undo belongs to compose turns, so it is left out.
 */
import type { ComposerPhase } from "../host/types";
import type { ChatInput } from "./useChatView";

export interface TalkProps {
  phase: ComposerPhase;
  onSubmit(text: string): void;
  context?: string | null;
  onClearContext?(): void;
  onUndo?(): void;
  placeholder?: string;
}

export function chatComposer(input: ChatInput | null, talk: TalkProps): TalkProps {
  if (!input) return talk;
  return { phase: input.phase, onSubmit: input.send, context: input.label, onClearContext: input.leave, placeholder: input.placeholder };
}
