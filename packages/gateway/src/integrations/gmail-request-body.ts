import { z } from "zod/v4";

/** Both Gmail transports refuse a larger JSON body. Draft schemas apply it to the encoded message before admission. */
export const GMAIL_MAX_REQUEST_BODY_BYTES = 128 * 1024;
const raw = z.string().min(1).max(GMAIL_MAX_REQUEST_BODY_BYTES).regex(/^[A-Za-z0-9_-]+={0,2}$/);
const label = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).refine(id => id !== "TRASH");
const labels = z.array(label).max(100).refine(ids => new Set(ids).size === ids.length).optional();
const modify = z.strictObject({ addLabelIds: labels, removeLabelIds: labels })
  .refine(body => (body.addLabelIds?.length ?? 0) + (body.removeLabelIds?.length ?? 0) > 0)
  .refine(body => !body.addLabelIds?.some(id => body.removeLabelIds?.includes(id)));
const gmailId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const draft = z.strictObject({ message: z.strictObject({ raw, threadId: gmailId.optional() }) });
const sendMessage = z.strictObject({ raw });
// A stored draft is sent only with the content its owner reviewed, never as Gmail last stored it.
const sendDraft = draft.extend({ id: gmailId });
const labelName = z.string().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/).refine(name => name.trim().length > 0);
const createLabel = z.strictObject({ name: labelName });
const createVisibleLabel = createLabel.extend({
  labelListVisibility: z.literal("labelShow"),
  messageListVisibility: z.literal("show"),
});
// Batch triage permits TRASH and SPAM but cannot apply or remove DRAFT or SENT.
const batchLabel = gmailId.refine(id => id !== "DRAFT" && id !== "SENT");
const batchLabels = z.array(batchLabel).max(20).refine(ids => new Set(ids).size === ids.length).optional();
const batchModify = z.strictObject({ ids: z.array(gmailId).min(1).max(100).refine(ids => new Set(ids).size === ids.length),
  addLabelIds: batchLabels, removeLabelIds: batchLabels })
  .refine(body => (body.addLabelIds?.length ?? 0) + (body.removeLabelIds?.length ?? 0) > 0)
  .refine(body => !body.addLabelIds?.some(id => body.removeLabelIds?.includes(id)));
const requestBytes = z.string().refine(value => Buffer.byteLength(value) <= GMAIL_MAX_REQUEST_BODY_BYTES);
const nativeCreateLabel = z.union([createLabel, createVisibleLabel]);

/** Call only after the method and path pass the Gmail allowlist. */
export function encodeGmailRequestBody(target: URL, method: string, body: unknown, native = false): string | undefined {
  if (method === "GET" || method === "DELETE") return z.undefined().parse(body);
  const path = target.pathname;
  // messages.trash takes no body: the action's empty object is checked and nothing is sent.
  if (path.endsWith("/trash")) return void z.strictObject({}).parse(body);
  const schema = method === "PUT" || path.endsWith("/drafts") ? draft
    : path.endsWith("/messages/send") ? sendMessage
      : path.endsWith("/drafts/send") ? sendDraft
        : path.endsWith("/messages/batchModify") ? batchModify
          : path.endsWith("/modify") ? modify
            : native ? nativeCreateLabel : createLabel;
  return requestBytes.parse(JSON.stringify(schema.parse(body)));
}
