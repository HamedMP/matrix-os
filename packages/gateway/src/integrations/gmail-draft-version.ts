import { createHash, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { BeforeGmailSend } from "./gmail-send-admission.js";
import { GMAIL_API_BASE } from "./gmail-url.js";
import type { PipedreamConnectClient } from "./pipedream.js";
import { GMAIL_DRAFT_VERSION_FIELDS, NativeGmailRequestError } from "./native-gmail/request.js";

const DraftVersion = z.object({ id: z.string(), message: z.object({ id: z.string().min(1), labelIds: z.array(z.string()).max(100).optional() }) });
/** The database lease outlives the four provider calls it can cover, each bounded at 10 s by its transport. */
const LEASE_MS = 60_000;
const WAIT_MS = 10_000;
/** A mutation that starts this long after the lease was requested could outlive it, so it is refused. */
const MUTATE_WITHIN_MS = 15_000;

type SendControl = [BeforeGmailSend?, AbortSignal?];

/** Database-backed state per draft, shared by every instance that can reach Gmail for the owner: the lease
 * that serializes its mutations, and the record of each confirmed send (see the request ledger). */
export interface GmailDraftLocks {
  acquireDraftLock(key: string, holder: string, leaseMs: number): Promise<boolean>;
  releaseDraftLock(key: string, holder: string): Promise<void>;
  claimSendAttempt(key: string, ownerId: string): Promise<"claimed" | "sent" | "uncertain">;
  settleSendAttempt(key: string, sent: boolean): Promise<void>;
}

export class GmailDraftConflictError extends Error {
  readonly statusCode = 412;
  constructor() { super("This draft changed. Reload it and try again."); this.name = "GmailDraftConflictError"; }
}

/** A send of this draft version was dispatched and no reply arrived. It is never dispatched again. */
export class GmailSendUncertainError extends Error {
  readonly code = "send_uncertain";
  constructor() { super("This message may already have been sent. Check Sent before sending it again."); this.name = "GmailSendUncertainError"; }
}

const note = (what: string) => (error: unknown) => console.warn(`[gmail] ${what}:`, error instanceof Error ? error.name : "UnknownError");

/** Serializes Matrix mutations of one draft across processes and checks the version the owner saw. The lease
 * holds no database connection, so the provider calls inside it cannot exhaust the pool.
 *
 * Gmail has no conditional write and can replace a draft's message under the same draft id at any moment, so
 * no request here consumes or overwrites the stored draft. `mutate` sends the owner's content as a new message
 * (send) or saves it as a new draft (update). The stored draft then goes to Trash only while it still is the
 * version that was checked; `messages.trash` names that version, so a newer edit is never touched.
 *
 * `messages.send` does not consume the draft, so nothing at Gmail stops the same version being sent twice. A
 * send is therefore recorded against the account, draft and reviewed version before it is dispatched. A repeat
 * finds the record: it reports the confirmed send, or refuses with `GmailSendUncertainError` when the earlier
 * dispatch got no reply. Neither sends again. */
export async function withGmailDraftVersion(client: PipedreamConnectClient,
  identity: { externalUserId: string; accountId: string }, action: string, params: Record<string, unknown>,
  control: SendControl, mutate: (control?: SendControl) => Promise<unknown>, locks?: GmailDraftLocks, ownerId?: string): Promise<unknown> {
  const sending = action === "send_draft";
  // A process-local mutex cannot serialize the platform's instances, so there is no fallback.
  if (!locks || sending && !ownerId) throw new NativeGmailRequestError();
  const { draftId, expectedMessageId } = params;
  const digest = (...version: unknown[]) => createHash("sha256")
    .update(JSON.stringify([identity.externalUserId, identity.accountId, draftId, ...version])).digest("hex");
  const key = digest(), attemptKey = digest(expectedMessageId);
  const holder = randomUUID();
  const started = performance.now();
  let requested = started;
  while (!await locks.acquireDraftLock(key, holder, LEASE_MS)) {
    control[1]?.throwIfAborted();
    // Another mutation of this draft is still running: the version the caller holds is about to be stale.
    if (performance.now() - started > WAIT_MS) throw new GmailDraftConflictError();
    await new Promise(resolve => setTimeout(resolve, 100));
    requested = performance.now();
  }
  /** The stored draft's message id, or undefined once the draft is gone or its message is in Trash. */
  const storedVersion = async () => {
    try {
      const result = DraftVersion.safeParse(await client.proxyGet({ ...identity, url: `${GMAIL_API_BASE}/drafts/${encodeURIComponent(String(draftId))}`,
        params: { fields: GMAIL_DRAFT_VERSION_FIELDS } }, ...control));
      if (!result.success || result.data.id !== draftId) throw new NativeGmailRequestError();
      return result.data.message.labelIds?.includes("TRASH") ? undefined : result.data.message.id;
    } catch (error: unknown) {
      if (error instanceof NativeGmailRequestError && error.statusCode === 404) return undefined;
      throw error;
    }
  };
  try {
    control[1]?.throwIfAborted();
    let result: unknown;
    const attempt = sending ? await locks.claimSendAttempt(attemptKey, ownerId!) : undefined;
    if (attempt === "uncertain") throw new GmailSendUncertainError();
    if (attempt === "sent") result = { alreadySent: true };
    else {
      let dispatched = false;
      try {
        if (await storedVersion() !== expectedMessageId) throw new GmailDraftConflictError();
        if (performance.now() - requested > MUTATE_WITHIN_MS) throw new NativeGmailRequestError();
        // The transport sends straight after its admission step, so passing that step means the send may have left.
        const sendControl: SendControl | undefined = sending
          ? [async signal => { await control[0]?.(signal); dispatched = true; }, control[1]] : undefined;
        result = await mutate(sendControl).catch((error: unknown) => {
          // Discard names the checked version; if it went away after the check, the provider changed nothing.
          throw error instanceof NativeGmailRequestError && error.statusCode === 404 ? new GmailDraftConflictError() : error;
        });
      } catch (error: unknown) {
        if (!sending) throw error;
        // Dispatched and not refused by the provider: the message may be out. The record stays, and no call sends it again.
        if (dispatched && !(error instanceof GmailDraftConflictError || error instanceof NativeGmailRequestError && error.providerRefused)) {
          throw new GmailSendUncertainError();
        }
        await locks.settleSendAttempt(attemptKey, false).catch(note("Send attempt not cleared; a repeat reads it as uncertain"));
        throw error;
      }
      if (sending) await locks.settleSendAttempt(attemptKey, true).catch(note("Send not recorded as confirmed; a repeat reads it as uncertain"));
    }
    if (action === "delete_draft") return result;
    // The owner's content is safe at Gmail now, so nothing below may fail the call. `kept` says the stored
    // draft is still there: it was edited in Gmail meanwhile, or it could not be checked or trashed.
    let kept = true;
    try {
      const current = await storedVersion();
      if (current === expectedMessageId) {
        await client.proxyPost({ ...identity, url: `${GMAIL_API_BASE}/messages/${encodeURIComponent(String(expectedMessageId))}/trash`, body: {} }, ...control);
      }
      kept = current !== undefined && current !== expectedMessageId;
    } catch (error: unknown) { note(`Stored draft kept after ${action}`)(error); }
    return { ...(typeof result === "object" ? result : {}), ...(sending ? { sent: true, draftKept: kept } : { competingDraft: kept }) };
  } finally {
    await locks.releaseDraftLock(key, holder).catch(note("Draft lease release failed; it expires on its own"));
  }
}
