import { z } from "zod/v4";

/**
 * M5.7 Fork and rewind (`3223:6753`) and M5.8 Rewound, with Undo (`3223:6872`)
 * on phones.
 *
 * swarm-stub: mirrors WS-5's `CanonicalForkChatResponseSchema`,
 * `CanonicalRewindChatResponseSchema`, `CanonicalChatRewindStateSchema` and the
 * reviewed refusals of `chat/branching-routes.ts` (`hamed/ws5-chat-memory`,
 * stack #4151–#4234), read leniently. Replace with the producer's when it lands (D23).
 */
const Id = z.string().min(1).max(128);
const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const MobileChatRewindSchema = z.object({
  id: Id,
  chatId: Id,
  throughMessageId: Id,
  hiddenMessages: Count,
  revisionAfter: Count,
  status: z.enum(["applied", "undone"]),
  filesRestored: z.boolean(),
});
export type MobileChatRewind = z.infer<typeof MobileChatRewindSchema>;

const ChatRecord = z.object({ chat: z.object({ id: Id, title: z.string().max(200).optional(), revision: Count }) });

export const MobileForkChatResponseSchema = z.object({
  record: ChatRecord,
  parent: z.object({ chatId: Id, title: z.string().max(200) }),
  copiedMessages: Count,
});
export const MobileRewindChatResponseSchema = z.object({ rewind: MobileChatRewindSchema, record: ChatRecord });
export const MobileChatRewindStateSchema = z.object({ latest: MobileChatRewindSchema.nullable() });

export type MessageBranchAction = "fork" | "rewind";

export const MESSAGE_BRANCH_LABEL: Record<MessageBranchAction, string> = {
  fork: "Fork from here",
  rewind: "Rewind to here",
};

/**
 * What a long press on a message adds to Copy and Share. Fork needs a message
 * the computer has saved; Rewind also needs something after it to hide, and
 * no run going (the desktop's "Stop and rewind" confirmation is not on phones yet).
 */
export function messageBranchActions(input: { saved: boolean; latest: boolean; running: boolean }): MessageBranchAction[] {
  if (!input.saved) return [];
  return input.latest || input.running ? ["fork"] : ["fork", "rewind"];
}

/** "Rewound · 3 messages hidden", the marker where the hidden messages were. */
export function rewindMarkerText(rewind: Pick<MobileChatRewind, "hiddenMessages" | "filesRestored">): string {
  const count = rewind.hiddenMessages;
  const hidden = `${count} ${count === 1 ? "message" : "messages"} hidden`;
  return `Rewound · ${hidden}${rewind.filesRestored ? ", files restored" : ""}`;
}

/** Undo stays on the marker until the next message is sent (the computer then refuses it). */
export function rewindUndoable(rewind: Pick<MobileChatRewind, "status"> | null): boolean {
  return rewind?.status === "applied";
}

// The refusals the computer has reviewed for people to read; anything else is a generic line.
const REVIEWED_REFUSALS = new Set([
  "This Chat already has an active Run.",
  "This chat is too long to fork here. Fork from an earlier reply.",
  "Chats with Google data can't be forked yet.",
  "That fork request was already used. Try again.",
  "That reply can't be forked. Refresh and try again.",
  "This rewind can't be undone after a new message.",
  "There is nothing after this reply to rewind.",
  "That reply can't be rewound. Refresh and try again.",
  "Files can't be restored on this computer yet. Rewind the chat only.",
]);

const GENERIC: Record<MessageBranchAction | "undo", string> = {
  fork: "Could not fork this chat. Try again.",
  rewind: "Could not rewind. Try again.",
  undo: "Could not undo. Try again.",
};

/** What to tell the person when a fork, rewind or undo is refused. */
export function branchingErrorText(body: unknown, action: MessageBranchAction | "undo"): string {
  const parsed = z.object({ error: z.object({ message: z.string().max(240) }) }).safeParse(body);
  return parsed.success && REVIEWED_REFUSALS.has(parsed.data.error.message) ? parsed.data.error.message : GENERIC[action];
}
