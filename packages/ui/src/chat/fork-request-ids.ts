/**
 * Request ids for whole-chat forks (row menu Fork, provider-lock recovery). One id per chat until a fork succeeds, so
 * a retry after a lost response returns the fork the server already made instead of creating another chat (the
 * gateway binds the id to the parent, cut and selection). Bounded: the oldest pending id is dropped first.
 */
const MAX_PENDING = 50;
const pending = new Map<string, string>();

export function wholeChatForkRequestId(chatId: string): string {
  const existing = pending.get(chatId);
  if (existing) return existing;
  const created = `req_fork_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
  if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
  pending.set(chatId, created);
  return created;
}

/** The fork for this chat succeeded; the next fork is a new request. */
export function wholeChatForkSettled(chatId: string): void {
  pending.delete(chatId);
}
