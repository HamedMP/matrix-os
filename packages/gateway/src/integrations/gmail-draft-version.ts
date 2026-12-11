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

/** A database-backed lease per draft, shared by every instance that can reach Gmail for the owner. */
export interface GmailDraftLocks {
  acquireDraftLock(key: string, holder: string, leaseMs: number): Promise<boolean>;
  releaseDraftLock(key: string, holder: string): Promise<void>;
}

export class GmailDraftConflictError extends Error {
  readonly statusCode = 412;
  constructor() { super("This draft changed. Reload it and try again."); this.name = "GmailDraftConflictError"; }
}

/** Serializes Matrix mutations of one draft across processes and checks the version the owner saw. The lease
 * holds no database connection, so the provider calls inside it cannot exhaust the pool.
 *
 * Gmail has no conditional write and can replace a draft's message under the same draft id at any moment, so
 * no request here consumes or overwrites the stored draft. `mutate` sends the owner's content as a new message
 * (send) or saves it as a new draft (update). The stored draft then goes to Trash only while it still is the
 * version that was checked; `messages.trash` names that version, so a newer edit is never touched. */
export async function withGmailDraftVersion(client: PipedreamConnectClient,
  identity: { externalUserId: string; accountId: string }, action: string, params: Record<string, unknown>,
  control: [BeforeGmailSend?, AbortSignal?], mutate: () => Promise<unknown>, locks?: GmailDraftLocks): Promise<unknown> {
  // A process-local mutex cannot serialize the platform's instances, so there is no fallback.
  if (!locks) throw new NativeGmailRequestError();
  const { draftId, expectedMessageId } = params;
  const key = createHash("sha256").update(JSON.stringify([identity.externalUserId, identity.accountId, draftId])).digest("hex");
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
    if (await storedVersion() !== expectedMessageId) throw new GmailDraftConflictError();
    if (performance.now() - requested > MUTATE_WITHIN_MS) throw new NativeGmailRequestError();
    const result = await mutate().catch((error: unknown) => {
      // Discard names the checked version; if it went away after the check, the provider changed nothing.
      throw error instanceof NativeGmailRequestError && error.statusCode === 404 ? new GmailDraftConflictError() : error;
    });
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
    } catch (error: unknown) {
      console.warn(`[gmail] Stored draft kept after ${action}:`, error instanceof Error ? error.name : "UnknownError");
    }
    return { ...(typeof result === "object" ? result : {}), ...(action === "send_draft" ? { sent: true, draftKept: kept } : { competingDraft: kept }) };
  } finally {
    await locks.releaseDraftLock(key, holder).catch((error: unknown) =>
      console.warn("[gmail] Draft lease release failed; it expires on its own:", error instanceof Error ? error.name : "UnknownError"));
  }
}
