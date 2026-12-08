import { z } from 'zod/v4';
import { boundedOperation } from '../../bounded-operation.js';
import { admitGmailSend, type BeforeGmailSend } from '../gmail-send-admission.js';
import { encodeGmailRequestBody } from '../gmail-request-body.js';

export const NATIVE_GMAIL_ACCOUNT = /^gmail_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function isNativeGmailAccount(id: string): boolean { return id.startsWith('gmail_'); }
export class NativeGmailRequestError extends Error {
  constructor(readonly statusCode = 502) { super('Gmail request unavailable'); this.name = 'NativeGmailRequestError'; }
}
export class NativeGmailHistoryExpiredError extends NativeGmailRequestError {
  readonly code = 'gmail_history_expired';
  constructor() { super(404); this.name = 'NativeGmailHistoryExpiredError'; }
}
const HistoryId = z.string().min(1).max(20).regex(/^\d+$/);
const HistoryPage = z.object({ historyId: HistoryId, nextPageToken: z.string().min(1).max(2048).optional(),
  history: z.array(z.object({ id: HistoryId }).passthrough()).max(500).optional() }).passthrough();
export interface GmailTokenSource {
  token(identity: { externalUserId: string; accountId: string }, signal?: AbortSignal): Promise<string>;
}
export interface NativeGmailRequest {
  externalUserId: string; accountId: string; url: string;
  params?: Record<string, string>; body?: Record<string, unknown>; headers?: Record<string, string>;
}
const identity = z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:@-]+$/);
const readPath = /^\/gmail\/v1\/users\/me\/(?:profile|labels|labels\/Label_[A-Za-z0-9_-]{1,122}|labels\/[A-Z][A-Z0-9_]{1,63}|drafts|history|messages|threads|messages\/[A-Za-z0-9_-]{1,128}|threads\/[A-Za-z0-9_-]{1,128}|messages\/[A-Za-z0-9_-]{1,128}\/attachments\/[A-Za-z0-9_-]{1,2048})$/;
const writePath = /^\/gmail\/v1\/users\/me\/(?:labels|drafts|drafts\/send|messages\/send|messages\/batchModify|messages\/[A-Za-z0-9_-]{1,128}\/modify)$/;
/** One stored draft: replaced with PUT or discarded with DELETE (the Mail app's draft lifecycle). Draft ids never
 * reach sent or received mail; `send` is the send endpoint, not a draft. */
export const draftPath = /^\/gmail\/v1\/users\/me\/drafts\/(?!send$)[A-Za-z0-9_-]{1,128}$/;
export const GMAIL_DRAFT_VERSION_FIELDS = 'id,message(id)';
const threadListPath = '/gmail/v1/users/me/threads';
const batchModifyPath = '/gmail/v1/users/me/messages/batchModify';
const deleteLabelPath = /^\/gmail\/v1\/users\/me\/labels\/Label_[A-Za-z0-9_-]{1,122}$/;
const queryKeys = new Set(['q', 'maxResults', 'pageToken', 'labelIds', 'startHistoryId', 'format', 'fields', 'includeSpamTrash']);
const Attachment = z.object({ size: z.number().int().min(0).max(1024 * 1024), data: z.string().max(1398104).regex(/^[A-Za-z0-9_-]*={0,2}$/) });

function allowedPath(method: string, pathname: string, nativeLabelCleanup: boolean): boolean {
  if (method === 'GET') return readPath.test(pathname) || draftPath.test(pathname);
  if (method === 'POST') return writePath.test(pathname);
  if (method === 'PUT') return draftPath.test(pathname);
  if (method === 'DELETE') return draftPath.test(pathname) || nativeLabelCleanup && deleteLabelPath.test(pathname);
  return false;
}

export function gmailTarget(input: NativeGmailRequest, method: string): URL {
  if (!NATIVE_GMAIL_ACCOUNT.test(input.accountId)) throw new NativeGmailRequestError();
  return gmailApiTarget(input, method, true);
}
/** Shared fixed Gmail API boundary; each transport independently validates its account identity. */
export function gmailApiTarget(input: Omit<NativeGmailRequest, 'accountId'>, method: string, nativeLabelCleanup = false): URL {
  if (!identity.safeParse(input.externalUserId).success || input.url.length > 8192
    || /\/(?:\.|%2e)/i.test(input.url) || input.headers && Object.keys(input.headers).length) {
    throw new NativeGmailRequestError();
  }
  const target = new URL(input.url);
  if (target.origin !== 'https://gmail.googleapis.com' || target.username || target.password || target.hash
    || !allowedPath(method, target.pathname, nativeLabelCleanup)) {
    throw new NativeGmailRequestError();
  }
  if (method === 'PUT' && input.body === undefined) throw new NativeGmailRequestError();
  if (method === 'DELETE' && (input.body !== undefined || Object.keys(input.params ?? {}).length || target.search)) throw new NativeGmailRequestError();
  for (const [key, value] of Object.entries(input.params ?? {})) target.searchParams.set(key, value);
  // Only the metadata projection for the edit-version check may read one draft.
  if (method === 'GET' && draftPath.test(target.pathname) &&
    (target.searchParams.size !== 1 || target.searchParams.get('fields') !== GMAIL_DRAFT_VERSION_FIELDS)) throw new NativeGmailRequestError();
  for (const [key, value] of target.searchParams) {
    if (!queryKeys.has(key) || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) throw new NativeGmailRequestError();
    if (key === 'maxResults' && (!/^\d{1,3}$/.test(value) || Number(value) < 1 || Number(value) > 500)) throw new NativeGmailRequestError();
    if (key === 'startHistoryId' && !/^\d{1,20}$/.test(value)) throw new NativeGmailRequestError();
    if (key === 'format' && !['full', 'minimal', 'metadata'].includes(value)) throw new NativeGmailRequestError();
    if (key === 'includeSpamTrash' && (value !== 'true' || method !== 'GET' || target.pathname !== threadListPath)) throw new NativeGmailRequestError();
  }
  // Gmail defaults list calls to 100; use one bounded page unless explicitly requested.
  if (method === 'GET' && /\/(messages|threads|history)$/.test(target.pathname) && !target.searchParams.has('maxResults')) target.searchParams.set('maxResults', '100');
  return target;
}
function cancel(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null): void {
  void body?.cancel().catch(error => console.warn('[native-gmail] Body cleanup failed:', error instanceof Error ? error.name : 'Unknown error'));
}
/** Gmail answers a delete and a batch label change with 204 and no body. True only for that exact reply;
 * a 204 to any other request, or one that carries bytes, is never a success. */
export function emptyGmailReply(response: Response, target: URL, method: string, signal: AbortSignal): boolean {
  if (response.status !== 204 || method !== 'DELETE' && !(method === 'POST' && target.pathname === batchModifyPath)) return false;
  signal.throwIfAborted();
  const length = response.headers.get('content-length');
  if (response.body || length !== null && length !== '0') { cancel(response.body); throw new NativeGmailRequestError(); }
  return true;
}

/** End-to-end deadline includes credential resolution, fetch, and streamed bytes. No implicit retries. */
export function createNativeGmailRequest(options: { oauth: GmailTokenSource; fetcher?: typeof fetch }) {
  return async (input: NativeGmailRequest, method: string, maxBytes = 2 * 1024 * 1024, callerSignal?: AbortSignal, beforeSend?: BeforeGmailSend): Promise<unknown> => {
    let target: URL;
    let body: string | undefined;
    try {
      target = gmailTarget(input, method);
      body = encodeGmailRequestBody(target, method, input.body, true);
    }
    catch (error) {
      if (error instanceof NativeGmailRequestError) throw error;
      console.warn('[native-gmail] Request rejected:', error instanceof Error ? error.name : 'Unknown error');
      throw new NativeGmailRequestError();
    }
    const attachment = target.pathname.includes('/attachments/');
    if (attachment) maxBytes = Math.min(maxBytes, 1400 * 1024);
    return boundedOperation(async signal => {
      const token = await options.oauth.token({ externalUserId: input.externalUserId, accountId: input.accountId }, signal);
      await admitGmailSend(signal, beforeSend);
      signal.throwIfAborted();
      const response = await (options.fetcher ?? fetch)(target.href, { method, body, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) } });
      if (emptyGmailReply(response, target, method, signal)) return {};
      return readGmailResponse(response, target, maxBytes, signal);
    }, 10_000, callerSignal);
  };
}

/** Shared bounded JSON/attachment reader. Callers own token resolution and admission before sending. */
export async function readGmailResponse(response: Response, target: URL, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  const attachment = target.pathname.includes('/attachments/');
  const length = response.headers.get('content-length');
  if (!response.ok || !response.body || length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    cancel(response.body);
    if (response.status === 404 && target.pathname.endsWith('/history')) throw new NativeGmailHistoryExpiredError();
    // Only coarse statuses reach the existing safe failure mapper. No upstream body or headers.
    throw new NativeGmailRequestError([401, 403, 404, 429].includes(response.status) ? response.status : 502);
  }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
  const aborted = () => cancel(reader); signal.addEventListener('abort', aborted, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted(); const next = await reader.read(); if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > maxBytes || chunks.length >= 4096) throw new NativeGmailRequestError();
      chunks.push(next.value);
    }
    signal.throwIfAborted();
    const result: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
    if (attachment) {
      const parsed = Attachment.safeParse(result);
      if (!parsed.success) throw new NativeGmailRequestError();
      const decoded = Buffer.from(parsed.data.data, 'base64url');
      const canonical = decoded.toString('base64url');
      const padded = canonical.padEnd(Math.ceil(canonical.length / 4) * 4, '=');
      if (decoded.byteLength !== parsed.data.size || parsed.data.data !== canonical && parsed.data.data !== padded) throw new NativeGmailRequestError();
      return parsed.data;
    }
    if (target.pathname.endsWith('/history') && !HistoryPage.safeParse(result).success) throw new NativeGmailRequestError();
    return result;
  } catch (error) {
    cancel(reader);
    if (error instanceof NativeGmailRequestError) throw error;
    throw new NativeGmailRequestError();
  } finally { signal.removeEventListener('abort', aborted); reader.releaseLock(); }
}
