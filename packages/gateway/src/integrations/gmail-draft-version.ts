import { z } from "zod/v4";
import type { BeforeGmailSend } from "./gmail-send-admission.js";
import type { PipedreamConnectClient } from "./pipedream.js";
import { GMAIL_DRAFT_VERSION_FIELDS, NativeGmailRequestError } from "./native-gmail/request.js";

const DraftVersion = z.object({ id: z.string(), message: z.object({ id: z.string().min(1) }) });

export class GmailDraftConflictError extends Error {
  readonly statusCode = 412;
  constructor() { super("This draft changed. Reload it and try again."); this.name = "GmailDraftConflictError"; }
}

export async function assertGmailDraftVersion(client: PipedreamConnectClient,
  input: { externalUserId: string; accountId: string; url: string }, params: Record<string, unknown> | undefined,
  control: [BeforeGmailSend?, AbortSignal?]): Promise<void> {
  const result = DraftVersion.safeParse(await client.proxyGet({ ...input, params: { fields: GMAIL_DRAFT_VERSION_FIELDS } }, ...control));
  if (!result.success || result.data.id !== params?.draftId) throw new NativeGmailRequestError();
  if (result.data.message.id !== params.expectedMessageId) throw new GmailDraftConflictError();
  // Gmail drafts.update documents no atomic message-id precondition. A client
  // that writes between this read and the PUT can still be overwritten.
}
