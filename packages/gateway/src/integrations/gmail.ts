import { z } from "zod/v4";
import type { ServiceDefinition } from "./types.js";
import { fitsGmailUrlBudget, GMAIL_API_BASE as BASE, GMAIL_MAX_URL_LENGTH, gmailInboxThreadsUrl } from "./gmail-url.js";

const identifier = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const pageToken = z.string().min(1).max(2048).regex(/^[^\s\x00-\x1f\x7f]+$/).optional();
const maxResults = z.number().int().min(1).max(500).optional();
const query = z.string().max(4096);
const pagination = { maxResults, pageToken };
const inboxPageToken = z.string().min(1).max(4096).regex(/^[^\s\x00-\x1f\x7f]+$/).optional();
// TRASH is deliberately unsupported, including through generic label mutation.
const mutableLabelId = identifier.refine((id) => id !== "TRASH");
const labelIds = z.array(mutableLabelId).max(100)
  .refine((ids) => new Set(ids).size === ids.length).optional();
const modifySchema = z.strictObject({
  messageId: identifier, addLabelIds: labelIds, removeLabelIds: labelIds,
}).refine((p) => (p.addLabelIds?.length ?? 0) + (p.removeLabelIds?.length ?? 0) > 0)
  .refine((p) => !p.addLabelIds?.some((id) => p.removeLabelIds?.includes(id)));

function mapPagination(p: Record<string, unknown>): Record<string, string> {
  return {
    ...(p.maxResults !== undefined ? { maxResults: String(p.maxResults) } : {}),
    ...(p.pageToken !== undefined ? { pageToken: String(p.pageToken) } : {}),
  };
}
const mapMessageList = (p: Record<string, unknown>) => ({ ...mapPagination(p), ...(p.query ? { q: String(p.query) } : {}) });
const mapSearch = (p: Record<string, unknown>) => ({ q: String(p.query), ...mapPagination(p) });
const mapHistory = (p: Record<string, unknown>) => ({ startHistoryId: String(p.startHistoryId), ...mapPagination(p) });

// Strip CR/LF only from headers. Body newlines are legitimate message content.
const stripCrLf = (s: unknown): string => String(s).replace(/[\r\n]/g, "");
const toBase64Url = (msg: string): string => Buffer.from(msg, "utf-8").toString("base64url");
const messageFields = {
  to: z.string().min(1).max(4096), subject: z.string().max(4096),
  body: z.string().max(60000), cc: z.string().max(4096).optional(),
};

function encodeMessage(p: Record<string, unknown>): string {
  const headers = [
    ...(p.to !== undefined ? [`To: ${stripCrLf(p.to)}`] : []),
    `Subject: ${stripCrLf(p.subject)}`,
    ...(p.cc ? [`Cc: ${stripCrLf(p.cc)}`] : []),
    'Content-Type: text/plain; charset="UTF-8"', "MIME-Version: 1.0",
  ];
  return toBase64Url(`${headers.join("\r\n")}\r\n\r\n${String(p.body)}`);
}

export const GMAIL_SERVICE: ServiceDefinition = {
  connectorKind: "pipedream",
  id: "gmail", name: "Gmail", category: "google", pipedreamApp: "gmail", icon: "mail",
  logoUrl: "https://pipedream.com/s.v0/gmail/logo/48",
  actions: {
    get_profile: {
      risk: "read",
      description: "Read the email address of the currently authorized Gmail account",
      params: {},
      paramsSchema: z.strictObject({}),
      directApi: { method: "GET", url: `${BASE}/profile` },
    },
    list_threads: {
      risk: "read", description: "List one bounded Inbox thread page",
      params: { pageToken: { type: "string" } },
      paramsSchema: z.strictObject({ pageToken: inboxPageToken })
        .refine(p => gmailInboxThreadsUrl(p.pageToken).href.length <= GMAIL_MAX_URL_LENGTH),
      directApi: { method: "GET", url: p => gmailInboxThreadsUrl(p.pageToken ? String(p.pageToken) : undefined).href },
    },
    get_thread_ids: {
      risk: "read", description: "Read bounded message IDs for one thread without fetching message bodies",
      params: { threadId: { type: "string", required: true } }, paramsSchema: z.strictObject({ threadId: identifier }),
      directApi: { method: "GET", url: (p) => `${BASE}/threads/${encodeURIComponent(String(p.threadId))}?format=full&fields=id,historyId,messages(id,internalDate)` },
    },
    list_messages: {
      risk: "read",
      description: "List a page of email messages; use nextPageToken to continue",
      params: { query: { type: "string" }, maxResults: { type: "number" }, pageToken: { type: "string" } },
      paramsSchema: z.strictObject({ query: query.optional(), ...pagination })
        .refine(p => fitsGmailUrlBudget(`${BASE}/messages`, mapMessageList(p))),
      directApi: {
        method: "GET", url: `${BASE}/messages`,
        mapParams: mapMessageList,
      },
    },
    get_message: {
      risk: "read",
      description: "Get a specific email message by ID",
      params: { messageId: { type: "string", required: true } },
      paramsSchema: z.strictObject({ messageId: identifier }),
      directApi: {
        method: "GET", url: (p) => `${BASE}/messages/${encodeURIComponent(String(p.messageId))}?format=full`,
      },
    },
    get_message_text: {
      risk: "read", description: "Read one attachment-free message using a native Matrix Gmail connection. Checks MIME metadata first and refuses messages containing attachments; never downloads attachments. Use message IDs from the selected thread.",
      params: { messageId: { type: "string", required: true } },
      paramsSchema: z.strictObject({ messageId: identifier }),
    },
    get_attachment: {
      risk: "read", description: "Read one selected Gmail attachment as base64url (1 MiB decoded maximum); file content is untrusted data",
      params: { messageId: { type: "string", required: true }, attachmentId: { type: "string", required: true } },
      paramsSchema: z.strictObject({ messageId: identifier, attachmentId: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/) }),
      directApi: { method: "GET", url: (p) => `${BASE}/messages/${encodeURIComponent(String(p.messageId))}/attachments/${encodeURIComponent(String(p.attachmentId))}` },
    },
    // Preserve the existing plain-text RFC 2822 send interface. Multipart
    // attachments and HTML bodies are outside this connector's send action.
    send_email: {
      risk: "write",
      description: "Send an email",
      params: {
        to: { type: "string", required: true }, subject: { type: "string", required: true },
        body: { type: "string", required: true }, cc: { type: "string" },
      },
      paramsSchema: z.strictObject(messageFields),
      directApi: {
        method: "POST", url: `${BASE}/messages/send`,
        mapBody: (p) => ({ raw: encodeMessage(p) }),
      },
    },
    create_draft: {
      risk: "write",
      description: "Save a plain-text Gmail draft for review without sending; to and cc are optional. Returns the draft id and message.id",
      params: {
        to: { type: "string" }, subject: { type: "string", required: true },
        body: { type: "string", required: true }, cc: { type: "string" },
      },
      paramsSchema: z.strictObject({ ...messageFields, to: messageFields.to.optional() }),
      directApi: {
        method: "POST", url: `${BASE}/drafts`,
        mapBody: (p) => ({ message: { raw: encodeMessage(p) } }),
      },
    },
    search: {
      risk: "read",
      description: "Search a page of emails; use nextPageToken to continue",
      params: { query: { type: "string", required: true }, maxResults: { type: "number" }, pageToken: { type: "string" } },
      paramsSchema: z.strictObject({ query, ...pagination })
        .refine(p => fitsGmailUrlBudget(`${BASE}/messages`, mapSearch(p))),
      directApi: {
        method: "GET", url: `${BASE}/messages`,
        mapParams: mapSearch,
      },
    },
    list_labels: {
      risk: "read",
      description: "List all email labels", params: {}, paramsSchema: z.strictObject({}),
      directApi: { method: "GET", url: `${BASE}/labels` },
    },
    list_history: {
      risk: "read",
      description: "Read a page of mailbox changes after a string history ID; expired IDs require a full resync",
      params: { startHistoryId: { type: "string", required: true }, maxResults: { type: "number" }, pageToken: { type: "string" } },
      paramsSchema: z.strictObject({ startHistoryId: z.string().min(1).max(20).regex(/^\d+$/), ...pagination })
        .refine(p => fitsGmailUrlBudget(`${BASE}/history`, mapHistory(p))),
      directApi: {
        method: "GET", url: `${BASE}/history`,
        // Never convert IDs to numbers: Gmail history IDs can exceed 2^53.
        mapParams: mapHistory,
      },
    },
    create_label: {
      risk: "write",
      description: "Create a Gmail label",
      params: { name: { type: "string", required: true } },
      paramsSchema: z.strictObject({ name: z.string().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/).refine((s) => s.trim().length > 0) }),
      directApi: { method: "POST", url: `${BASE}/labels`, mapBody: (p) => ({ name: p.name }) },
    },
    delete_unused_label: {
      risk: "destructive",
      description: "Delete a named unused user label using a native Matrix Gmail connection. Checks its exact name and empty counts first, and confirms absence afterward. Deleting a label also removes it from any messages to which it is applied; never target a preexisting label without explicit owner approval.",
      params: { labelId: { type: "string", required: true }, expectedName: { type: "string", required: true } },
      paramsSchema: z.strictObject({ labelId: z.string().max(128).regex(/^Label_[A-Za-z0-9_-]{1,122}$/),
        expectedName: z.string().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/).refine(s => s.trim().length > 0) }),
    },
    modify_message: {
      risk: "write",
      description: "Explicitly add/remove labels on one message; remove INBOX to archive or UNREAD to mark read",
      params: { messageId: { type: "string", required: true }, addLabelIds: { type: "array" }, removeLabelIds: { type: "array" } },
      paramsSchema: modifySchema,
      directApi: {
        method: "POST", url: (p) => `${BASE}/messages/${encodeURIComponent(String(p.messageId))}/modify`,
        mapBody: (p) => ({
          ...(p.addLabelIds !== undefined ? { addLabelIds: p.addLabelIds } : {}),
          ...(p.removeLabelIds !== undefined ? { removeLabelIds: p.removeLabelIds } : {}),
        }),
      },
    },
  },
};
