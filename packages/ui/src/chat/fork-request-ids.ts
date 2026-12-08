/**
 * Request ids for whole-chat forks (row menu Fork, provider-lock recovery). One id per chat until a fork succeeds, so
 * a retry after a lost response returns the fork the server already made instead of creating another chat (the
 * gateway binds the id to the parent, cut and selection). Bounded without eviction: an unresolved id is never
 * dropped (its fork may exist), so at capacity a fork of another chat is refused until one settles.
 */
const MAX_PENDING = 50;
const pending = new Map<string, string>();
const inflight = new Map<string, Promise<unknown>>();

export function wholeChatForkRequestId(chatId: string): string {
  const existing = pending.get(chatId);
  if (existing) return existing;
  if (pending.size >= MAX_PENDING) throw Object.assign(new Error("ForkBusy"), { name: "ForkBusy" });
  const created = `req_fork_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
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
  let clientRequestId: string;
  try { clientRequestId = wholeChatForkRequestId(chatId); } catch (error: unknown) { return Promise.reject(error); }
  const promise: Promise<T> = run(clientRequestId)
    .then((result) => { wholeChatForkSettled(chatId, clientRequestId); return result; })
    .finally(() => { if (inflight.get(chatId) === promise) inflight.delete(chatId); });
  // Bounded by `pending`: every in-flight chat holds one of its at most MAX_PENDING ids.
  inflight.set(chatId, promise);
  return promise;
}
