/**
 * Request ids for whole-chat forks (row menu Fork, provider-lock recovery). One id per chat until a fork succeeds, so
 * a retry after a lost response returns the fork the server already made instead of creating another chat (the
 * gateway binds the id to the parent, cut and selection). Bounded: the oldest entry is dropped first.
 */
const MAX_PENDING = 50;
const pending = new Map<string, string>();
const inflight = new Map<string, Promise<unknown>>();

export function wholeChatForkRequestId(chatId: string): string {
  const existing = pending.get(chatId);
  if (existing) return existing;
  const created = `req_fork_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
  if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
  pending.set(chatId, created);
  return created;
}

/** The fork sent with `clientRequestId` succeeded. A late response for an older request never clears a newer one. */
export function wholeChatForkSettled(chatId: string, clientRequestId: string): void {
  if (pending.get(chatId) === clientRequestId) pending.delete(chatId);
}

/**
 * Runs one whole-chat fork per chat at a time: a second click while a fork is in flight joins it instead of sending
 * another request. The id is released only after success, so a retry after a failure replays the same request.
 */
export function forkWholeChatOnce<T>(chatId: string, run: (clientRequestId: string) => Promise<T>): Promise<T> {
  const running = inflight.get(chatId);
  if (running) return running as Promise<T>;
  const clientRequestId = wholeChatForkRequestId(chatId);
  const promise: Promise<T> = run(clientRequestId)
    .then((result) => { wholeChatForkSettled(chatId, clientRequestId); return result; })
    .finally(() => { if (inflight.get(chatId) === promise) inflight.delete(chatId); });
  if (inflight.size >= MAX_PENDING) inflight.delete(inflight.keys().next().value!);
  inflight.set(chatId, promise);
  return promise;
}
