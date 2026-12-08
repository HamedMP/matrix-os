import { z } from "zod/v4";
import { BotIntegrationError } from "../../bots/integration-client.js";
import { PERSON_MIN_SENT } from "../extract/people.js";
import { SNIPPET_MAX_CHARS, type SourceAddress, type SourceDoc } from "../extract/types.js";
import { googleCall, type BrainGoogleRead } from "./google.js";

const PAGE_SIZE = 25;
const BODY_MAX_BYTES = 16 * 1024;
const BASE64_MAX_CHARS = Math.ceil(BODY_MAX_BYTES / 3) * 4;
const MAX_SENT_PREFLIGHT = 500;
const MAX_FREQUENT_CONTACTS = 100;
const MAX_CONTACT_CANDIDATES = 2_000;
const METADATA_HEADERS = ["From", "To", "Subject"];
const HEADER_FIELDS = "id,internalDate,historyId,labelIds,payload(headers)";
const PART_FIELDS = "mimeType,filename,headers,body(data,attachmentId)";
const BODY_FIELDS = `${HEADER_FIELDS},payload(${PART_FIELDS},parts(${PART_FIELDS},parts(${PART_FIELDS},parts(${PART_FIELDS}))))`;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const token = z.string().min(1).max(1024);
const historyId = z.string().regex(/^\d{1,20}$/);
const part = z.object({
  mimeType: z.string().max(128).optional(),
  filename: z.string().max(1024).optional(),
  headers: z.array(z.object({ name: z.string().max(128), value: z.string().max(32_768) })).max(128).optional(),
  body: z.object({ data: z.string().transform((value) => value.slice(0, BASE64_MAX_CHARS)), attachmentId: z.string().max(1024).optional() }).partial().optional(),
});
const mime = part.extend({ parts: z.array(part.extend({ parts: z.array(part.extend({ parts: z.array(part).max(50).optional() })).max(50).optional() })).max(50).optional() });
const message = z.object({
  id, historyId: historyId.optional(), internalDate: z.string().regex(/^\d{1,13}$/),
  labelIds: z.array(z.string().max(256)).max(500).optional(),
  payload: mime.optional(),
});
const ids = z.array(z.object({ id })).max(PAGE_SIZE);
const listPage = z.object({ messages: ids.optional(), nextPageToken: token.optional() });
const historyPage = z.object({
  history: z.array(z.object({ messagesAdded: z.array(z.object({ message: z.object({ id }) })).max(100).optional() })).max(PAGE_SIZE).optional(),
  nextPageToken: token.optional(), historyId,
});

type Mime = z.infer<typeof part> & { parts?: Mime[] };
export const GmailCursorSchema = z.strictObject({
  mode: z.enum(["headers", "receipts", "frequent", "history", "sent_contacts"]),
  pageToken: token.optional(), nextPageToken: token.optional(),
  ids: z.array(id).max(2_500).optional(), contactBatch: z.number().int().min(0).max(10).optional(),
  historyId: historyId.optional(),
});
export type GmailCursor = z.infer<typeof GmailCursorSchema>;

function addresses(raw: string): SourceAddress[] {
  return (raw.match(/"[^"]*"[^,]*|[^,]+/g) ?? []).slice(0, 50).flatMap((chunk) => {
    const angle = chunk.match(/^(.*?)<([^<>]+)>\s*$/);
    const address = (angle?.[2] ?? chunk).trim().toLowerCase();
    if (!/^[^\s<>,@]{1,64}@[a-z0-9.-]{1,189}$/i.test(address)) return [];
    return [{ address, name: angle?.[1]?.trim().replace(/^"|"$/g, "").slice(0, 120) || null }];
  });
}

function htmlText(html: string): string {
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[^]*?-->/g, " ").replace(/<[^>]*>/g, " ")
    .replace(/&(?:nbsp|#160);/gi, " ").replace(/&euro;|&#8364;/gi, "€").replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ");
}

function snippet(payload: Mime | undefined): string {
  let remaining = BODY_MAX_BYTES;
  function text(entry: Mime): string {
    if (remaining <= 0 || entry.filename || entry.body?.attachmentId ||
      entry.headers?.some((h) => h.name.toLowerCase() === "content-disposition" && /^\s*attachment\b/i.test(h.value))) return "";
    if ((entry.mimeType === "text/plain" || entry.mimeType === "text/html") && entry.body?.data) {
      const bytes = Buffer.from(entry.body.data.slice(0, Math.ceil(remaining / 3) * 4), "base64url").subarray(0, remaining);
      remaining -= bytes.length;
      const decoded = bytes.toString("utf8");
      return entry.mimeType === "text/html" ? htmlText(decoded) : decoded;
    }
    if (!entry.mimeType?.startsWith("multipart/")) return "";
    const children = entry.parts ?? [];
    if (entry.mimeType === "multipart/alternative") {
      const preferred = children.find((part) => part.mimeType === "text/plain");
      if (preferred) return text(preferred) || children.filter((part) => part !== preferred).map(text).join("\n");
    }
    return children.map(text).join("\n");
  }
  return (payload ? text(payload) : "").trim().slice(0, SNIPPET_MAX_CHARS);
}

async function get(read: BrainGoogleRead, signal: AbortSignal, id: string, body: boolean) {
  const raw = await googleCall(signal, (callSignal) => read({
    method: "users.messages.get",
    params: body ? { id, format: "full", fields: BODY_FIELDS } :
      { id, format: "metadata", metadataHeaders: METADATA_HEADERS, fields: HEADER_FIELDS },
  }, callSignal));
  const result = message.parse(raw);
  if (result.id !== id) throw new Error("Unexpected message identifier");
  return result;
}

function sourceDoc(value: z.infer<typeof message>, body: boolean): SourceDoc {
  const header = (name: string) => value.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
  return {
    itemId: `gmail:${value.id}`, kind: "email", direction: value.labelIds?.includes("SENT") ? "sent" : "received",
    from: addresses(header("from"))[0] ?? { address: "", name: null },
    to: addresses(header("to")), subject: header("subject").slice(0, 512),
    date: new Date(Number(value.internalDate)).toISOString(), snippet: body ? snippet(value.payload) : "",
  };
}

async function list(read: BrainGoogleRead, signal: AbortSignal, q: string, pageToken?: string) {
  return listPage.parse(await googleCall(signal, (callSignal) => read({
    method: "users.messages.list", params: { q, maxResults: PAGE_SIZE, pageToken },
  }, callSignal)));
}

const contactAddress = z.string().max(254).regex(/^[a-z0-9._+%-]+@[a-z0-9.-]+$/);
export const GmailContactsSchema = z.array(contactAddress).max(MAX_FREQUENT_CONTACTS);
export const GmailContactScanSchema = z.object({
  seen: z.array(id).max(MAX_SENT_PREFLIGHT),
  counts: z.array(z.tuple([contactAddress, z.number().int().min(1).max(PERSON_MIN_SENT)])).max(MAX_CONTACT_CANDIDATES),
  pages: z.number().int().min(0).max(Math.ceil(MAX_SENT_PREFLIGHT / PAGE_SIZE)),
});

type ContactScan = z.infer<typeof GmailContactScanSchema>;

/** One read of sent metadata. Counts live only in the resumable job until contact discovery completes. */
export async function frequentContactStep(
  read: BrainGoogleRead, signal: AbortSignal, since: number, own: readonly string[], cursor: GmailCursor,
  scan: ContactScan,
): Promise<{ cursor: GmailCursor | null; scan: ContactScan; contacts?: string[] }> {
  const finished = () => ({
    cursor: null, scan,
    contacts: scan.counts.filter(([, count]) => count === PERSON_MIN_SENT).map(([address]) => address).sort().slice(0, MAX_FREQUENT_CONTACTS),
  });
  if (scan.seen.length >= MAX_SENT_PREFLIGHT) return finished();
  if (!cursor.ids) {
    if (scan.pages >= Math.ceil(MAX_SENT_PREFLIGHT / PAGE_SIZE)) return finished();
    const page = await list(read, signal, `after:${Math.floor(since / 1000)} in:sent`, cursor.pageToken);
    return {
      cursor: { ...cursor, ids: [...new Set(page.messages?.map((row) => row.id) ?? [])], nextPageToken: page.nextPageToken },
      scan: { ...scan, pages: scan.pages + 1 },
    };
  }
  const [messageId, ...rest] = cursor.ids;
  if (!messageId) {
    return cursor.nextPageToken ? { cursor: { mode: "sent_contacts", pageToken: cursor.nextPageToken }, scan } : finished();
  }
  const next = { ...cursor, ids: rest };
  if (scan.seen.includes(messageId)) return { cursor: next, scan };
  const doc = sourceDoc(await get(read, signal, messageId, false), false);
  const counts = new Map(scan.counts);
  if (doc.direction === "sent" && Date.parse(doc.date) >= since) {
    const ownAddresses = new Set(own.slice(0, 50).map((value) => value.toLowerCase()));
    for (const address of new Set(doc.to.map((recipient) => recipient.address))) {
      if (ownAddresses.has(address) || address === doc.from.address || !contactAddress.safeParse(address).success) continue;
      const count = counts.get(address);
      if (count === undefined && counts.size >= MAX_CONTACT_CANDIDATES) continue;
      counts.set(address, Math.min(PERSON_MIN_SENT, (count ?? 0) + 1));
    }
  }
  return { cursor: next, scan: { ...scan, seen: [...scan.seen, messageId], counts: [...counts] } };
}

type GmailScopes = { headers: boolean; receiptBodies: boolean; frequentContactBodies: boolean };
const CONTACTS_PER_SEARCH = 10;
const RECEIPT_QUERY = '{subject:receipt subject:invoice subject:renewal subject:"payment confirmation" subject:"order confirmation"}';

export function gmailCursors(scopes: GmailScopes, syncHistoryId: string | null): GmailCursor[] {
  const cursors: GmailCursor[] = [];
  if (scopes.receiptBodies) cursors.push({ mode: "receipts" });
  if (scopes.frequentContactBodies) cursors.push({ mode: "sent_contacts" });
  if (scopes.headers) cursors.push({ mode: syncHistoryId && !scopes.receiptBodies && !scopes.frequentContactBodies ? "history" : "headers" });
  return cursors;
}

export async function gmailStep(input: {
  read: BrainGoogleRead; signal: AbortSignal; since: number;
  cursor: GmailCursor; contacts: readonly string[]; syncHistoryId: string | null;
}): Promise<{ docs: SourceDoc[]; cursor: GmailCursor | null; historyId?: string }> {
  const { read, signal, since, cursor, contacts, syncHistoryId } = input;
  const { mode, pageToken, contactBatch = 0 } = cursor;
  const batch = contacts.slice(contactBatch * CONTACTS_PER_SEARCH, (contactBatch + 1) * CONTACTS_PER_SEARCH);
  if (!cursor.ids) {
    if (mode === "history") {
      try {
        const page = historyPage.parse(await googleCall(signal, (callSignal) => read({ method: "users.history.list", params: {
          startHistoryId: syncHistoryId!, pageToken, maxResults: PAGE_SIZE, historyTypes: "messageAdded",
        } }, callSignal)));
        const messages = page.history?.flatMap((entry) => entry.messagesAdded?.map(({ message }) => message.id) ?? []) ?? [];
        return { docs: [], cursor: { ...cursor, ids: [...new Set(messages)], nextPageToken: page.nextPageToken, historyId: page.historyId } };
      } catch (error: unknown) {
        if (error instanceof BotIntegrationError && error.code === "resync_required") return { docs: [], cursor: { mode: "headers" } };
        throw error;
      }
    }
    const query = mode === "frequent" ? `{${batch.flatMap((address) => [`from:${address}`, `to:${address}`]).join(" ")}}` : mode === "receipts" ? RECEIPT_QUERY : "";
    const page = await list(read, signal, `after:${Math.floor(since / 1000)} ${query}`.trim(), pageToken);
    return { docs: [], cursor: { ...cursor, ids: [...new Set(page.messages?.map((row) => row.id) ?? [])], nextPageToken: page.nextPageToken } };
  }
  const [messageId, ...rest] = cursor.ids;
  if (!messageId) {
    if (cursor.nextPageToken) return { docs: [], cursor: { mode, contactBatch, pageToken: cursor.nextPageToken } };
    if (mode === "frequent" && contacts.length > (contactBatch + 1) * CONTACTS_PER_SEARCH) {
      return { docs: [], cursor: { mode, contactBatch: contactBatch + 1 } };
    }
    return { docs: [], cursor: null, ...(mode === "history" ? { historyId: cursor.historyId } : {}) };
  }
  const hasBody = mode === "receipts" || mode === "frequent";
  const value = await get(read, signal, messageId, hasBody);
  const doc = sourceDoc(value, hasBody);
  const matches = mode !== "frequent" || batch.includes(doc.from.address) || doc.to.some((address) => batch.includes(address.address));
  return {
    docs: matches && Date.parse(doc.date) >= since ? [doc] : [],
    cursor: { ...cursor, ids: rest },
    ...(mode !== "history" && value.historyId ? { historyId: value.historyId } : {}),
  };
}
