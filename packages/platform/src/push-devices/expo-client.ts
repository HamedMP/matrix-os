/**
 * Spec 652 C3: the platform's Expo Push API client.
 *
 * Every request has a 10 s timeout and refuses redirects. Sends go in chunks
 * of 100 messages and receipt lookups in chunks of 1,000 ids. Expo's own
 * error text never leaves this module: outcomes carry only Expo's short
 * error code, and logs carry status codes and error names.
 */
import { z } from 'zod/v4';
import { errorNameOf, logEvent } from '../structured-log.js';

export const EXPO_PUSH_BASE_URL = 'https://exp.host';
export const EXPO_PUSH_TIMEOUT_MS = 10_000;
export const EXPO_SEND_CHUNK = 100;
export const EXPO_RECEIPT_CHUNK = 1_000;
const SEND_PATH = '/--/api/v2/push/send';
const RECEIPTS_PATH = '/--/api/v2/push/getReceipts';
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEV_BASE_URL_ENV = 'MATRIX_DEV_EXPO_PUSH_BASE_URL';

/** One Expo push message. `to` is the device's Expo push token. */
export interface ExpoPushMessage {
  to: string;
  [field: string]: unknown;
}

export type ExpoSendOutcome =
  /** Expo accepted the message; its receipt arrives later under `ticketId`. */
  | { status: 'ok'; ticketId: string }
  /** Expo refused the message. `error` is Expo's code, such as `DeviceNotRegistered`. */
  | { status: 'error'; error: string | null }
  /** Expo answered 2xx without readable tickets: it may have sent, so do not resend. */
  | { status: 'unknown' }
  /** The request failed or Expo answered an error status: nothing was sent. */
  | { status: 'unsent' };

export type ExpoReceipt = { status: 'ok' } | { status: 'error'; error: string | null };

export class ExpoPushUnavailableError extends Error {
  constructor() {
    super('Expo push service unavailable');
    this.name = 'ExpoPushUnavailableError';
  }
}

const ErrorCodeSchema = z.string().regex(/^[A-Za-z]{1,64}$/);
const ResultSchema = z.union([
  z.object({ status: z.literal('ok'), id: z.string().min(1).max(256).optional() }),
  z.object({ status: z.literal('error'), details: z.object({ error: z.unknown().optional() }).optional() }),
]);
const TicketsSchema = z.object({ data: z.array(ResultSchema).max(EXPO_SEND_CHUNK) });
const ReceiptsSchema = z.object({ data: z.record(z.string().max(256), ResultSchema) });

function errorCode(result: z.infer<typeof ResultSchema>): string | null {
  if (result.status !== 'error') return null;
  const parsed = ErrorCodeSchema.safeParse(result.details?.error);
  return parsed.success ? parsed.data : null;
}

/** Reads at most `MAX_RESPONSE_BYTES` and parses JSON; undefined when larger or unreadable. */
async function readJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'));
  if (!response.body || (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES)) {
    await response.body?.cancel();
    return undefined;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; // At most 1 MiB, released after parsing.
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(next.value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } catch (error: unknown) {
    logEvent('WARNING', 'push_relay.expo_response_unreadable', { errorName: errorNameOf(error) });
    return undefined;
  } finally {
    reader.releaseLock();
  }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

export interface ExpoPushClientOptions {
  /** Expo enhanced push security token (C5). Absent until then: sends go without one. */
  accessToken?: string;
  /** Defaults to Expo's production service. Tests and local checks point it at a fake. */
  baseUrl?: string;
  timeoutMs?: number;
  /** Test seam; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export class ExpoPushClient {
  readonly #accessToken: string | undefined;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: ExpoPushClientOptions = {}) {
    const base = new URL(options.baseUrl ?? EXPO_PUSH_BASE_URL);
    if ((base.protocol !== 'https:' && base.protocol !== 'http:') || base.username || base.password || base.search || base.hash) {
      throw new Error('Invalid Expo push base URL');
    }
    this.#baseUrl = base.origin;
    this.#accessToken = options.accessToken || undefined;
    this.#timeoutMs = options.timeoutMs ?? EXPO_PUSH_TIMEOUT_MS;
    this.#fetch = options.fetch ?? fetch;
  }

  /** One outcome per message, in order. Never throws: a failed chunk reports `unsent`. */
  async send(messages: readonly ExpoPushMessage[]): Promise<ExpoSendOutcome[]> {
    const outcomes: ExpoSendOutcome[] = [];
    for (const part of chunk(messages, EXPO_SEND_CHUNK)) {
      const body = await this.#post(SEND_PATH, part, 'send');
      if (body === null) {
        outcomes.push(...part.map((): ExpoSendOutcome => ({ status: 'unsent' })));
        continue;
      }
      const tickets = TicketsSchema.safeParse(body);
      if (!tickets.success || tickets.data.data.length !== part.length) {
        logEvent('WARNING', 'push_relay.expo_tickets_unreadable', { messages: part.length });
        outcomes.push(...part.map((): ExpoSendOutcome => ({ status: 'unknown' })));
        continue;
      }
      outcomes.push(...tickets.data.data.map((ticket): ExpoSendOutcome => {
        if (ticket.status === 'error') return { status: 'error', error: errorCode(ticket) };
        return ticket.id ? { status: 'ok', ticketId: ticket.id } : { status: 'unknown' };
      }));
    }
    return outcomes;
  }

  /**
   * Receipts Expo holds for these ticket ids. Ids Expo does not answer (not
   * ready yet, or older than a day) are absent. Throws `ExpoPushUnavailableError`
   * when a request fails, so the caller retries on its next pass.
   */
  async getReceipts(ticketIds: readonly string[]): Promise<Map<string, ExpoReceipt>> {
    const receipts = new Map<string, ExpoReceipt>();
    for (const ids of chunk(ticketIds, EXPO_RECEIPT_CHUNK)) {
      const body = await this.#post(RECEIPTS_PATH, { ids }, 'receipts');
      const parsed = ReceiptsSchema.safeParse(body);
      if (body === null || !parsed.success) throw new ExpoPushUnavailableError();
      for (const id of ids) {
        const receipt = Object.hasOwn(parsed.data.data, id) ? parsed.data.data[id] : undefined;
        if (!receipt) continue;
        receipts.set(id, receipt.status === 'ok' ? { status: 'ok' } : { status: 'error', error: errorCode(receipt) });
      }
    }
    return receipts;
  }

  /** The parsed 2xx body (undefined if unreadable), or null when nothing was accepted. */
  async #post(path: string, payload: unknown, operation: 'send' | 'receipts'): Promise<unknown> {
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
    if (this.#accessToken) headers.authorization = `Bearer ${this.#accessToken}`;
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error',
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error: unknown) {
      logEvent('WARNING', 'push_relay.expo_unavailable', { operation, errorName: errorNameOf(error) });
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel().catch((error: unknown) => {
        logEvent('WARNING', 'push_relay.expo_response_discard_failed', { errorName: errorNameOf(error) });
      });
      logEvent('WARNING', 'push_relay.expo_unavailable', { operation, status: response.status });
      return null;
    }
    return readJson(response);
  }
}

function isLoopbackDevUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error: unknown) {
    if (error instanceof TypeError) return false;
    throw error;
  }
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
}

/**
 * The platform's client. `MATRIX_DEV_EXPO_PUSH_BASE_URL` points it at a local
 * fake Expo for development checks; it is honoured only outside production and
 * only for a plain `http://` loopback origin, so it can never redirect real
 * pushes. No access token until C5.
 */
export function createExpoPushClientFromEnv(env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): ExpoPushClient {
  const devBaseUrl = env[DEV_BASE_URL_ENV];
  let baseUrl = EXPO_PUSH_BASE_URL;
  if (devBaseUrl) {
    if (env.NODE_ENV !== 'production' && isLoopbackDevUrl(devBaseUrl)) baseUrl = devBaseUrl;
    else logEvent('WARNING', 'push_relay.dev_expo_url_ignored', {});
  }
  return new ExpoPushClient({ baseUrl, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
}
