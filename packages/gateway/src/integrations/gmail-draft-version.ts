import { z } from "zod/v4";
import type { BeforeGmailSend } from "./gmail-send-admission.js";
import { GMAIL_API_BASE } from "./gmail-url.js";
import type { PipedreamConnectClient } from "./pipedream.js";
import { GMAIL_DRAFT_VERSION_FIELDS, NativeGmailRequestError } from "./native-gmail/request.js";
import { KeyedMutex } from "../office/path-mutex.js";

const DraftVersion = z.object({ id: z.string(), message: z.object({ id: z.string().min(1) }) });
const draftLocks = new KeyedMutex({ maxKeys: 128, maxWaitersPerKey: 8 });
const DRAFT_LOCK_WAIT_MS = 10_000;

export class GmailDraftConflictError extends Error {
  readonly statusCode = 412;
  constructor() { super("This draft changed. Reload it and try again."); this.name = "GmailDraftConflictError"; }
}

export function withGmailDraftVersion<T>(client: PipedreamConnectClient,
  identity: { externalUserId: string; accountId: string }, params: Record<string, unknown>,
  control: [BeforeGmailSend?, AbortSignal?], mutate: () => Promise<T>): Promise<T> {
  const { draftId, expectedMessageId } = params;
  const key = JSON.stringify([identity.externalUserId, identity.accountId, draftId]);
  const until = performance.now() + DRAFT_LOCK_WAIT_MS;
  return draftLocks.run(key, async () => {
    control[1]?.throwIfAborted();
    const url = `${GMAIL_API_BASE}/drafts/${encodeURIComponent(String(draftId))}`;
    const result = DraftVersion.safeParse(await client.proxyGet({ ...identity, url,
      params: { fields: GMAIL_DRAFT_VERSION_FIELDS } }, ...control));
    if (!result.success || result.data.id !== draftId) throw new NativeGmailRequestError();
    if (result.data.message.id !== expectedMessageId) throw new GmailDraftConflictError();
    // The mutex protects this process only. Gmail has no atomic version condition,
    // so an edit made directly in Gmail between the GET and the mutation can race it.
    return mutate();
  }, { deadline: { remainingMs: () => until - performance.now() } });
}
