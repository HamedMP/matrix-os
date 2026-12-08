import { createHash, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { BeforeGmailSend } from "./gmail-send-admission.js";
import { GMAIL_API_BASE } from "./gmail-url.js";
import type { PipedreamConnectClient } from "./pipedream.js";
import { GMAIL_DRAFT_VERSION_FIELDS, NativeGmailRequestError } from "./native-gmail/request.js";

const DraftVersion = z.object({ id: z.string(), message: z.object({ id: z.string().min(1) }) });
/** The database lease outlives the two provider calls it covers, each bounded at 10 s by its transport. */
const LEASE_MS = 30_000;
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
 * holds no database connection, so the provider calls inside it cannot exhaust the pool. */
export async function withGmailDraftVersion<T>(client: PipedreamConnectClient,
  identity: { externalUserId: string; accountId: string }, params: Record<string, unknown>,
  control: [BeforeGmailSend?, AbortSignal?], mutate: () => Promise<T>, locks?: GmailDraftLocks): Promise<T> {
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
  try {
    control[1]?.throwIfAborted();
    const url = `${GMAIL_API_BASE}/drafts/${encodeURIComponent(String(draftId))}`;
    const result = DraftVersion.safeParse(await client.proxyGet({ ...identity, url,
      params: { fields: GMAIL_DRAFT_VERSION_FIELDS } }, ...control));
    if (!result.success || result.data.id !== draftId) throw new NativeGmailRequestError();
    if (result.data.message.id !== expectedMessageId) throw new GmailDraftConflictError();
    if (performance.now() - requested > MUTATE_WITHIN_MS) throw new NativeGmailRequestError();
    return await mutate();
  } catch (error: unknown) {
    // The draft or its checked version went away after the check, so the provider changed nothing.
    if (error instanceof NativeGmailRequestError && error.statusCode === 404) throw new GmailDraftConflictError();
    throw error;
  } finally {
    await locks.releaseDraftLock(key, holder).catch((error: unknown) =>
      console.warn("[gmail] Draft lease release failed; it expires on its own:", error instanceof Error ? error.name : "UnknownError"));
  }
}
