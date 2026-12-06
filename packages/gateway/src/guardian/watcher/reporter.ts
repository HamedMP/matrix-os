import {
  GuardianIncidentResponseSchema,
  GuardianWindowResponseSchema,
  type IncidentSummary,
} from "@matrix-os/contracts/onboarding-guardian";
import { createIncidentQueue } from "./queue.js";

/** Sends incident summaries to the platform with the gateway's per-handle token. */

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4_096;

export interface GuardianReporterOptions {
  baseUrl: string;
  handle: string;
  token: string;
  fetchImpl?: typeof fetch;
  /** Called with the platform's window end after every answered request; null means no window. */
  onWindow: (windowEndsAt: string | null) => void | Promise<void>;
  log: (message: string) => void;
}

export type WindowLookup = { ok: true; windowEndsAt: string | null } | { ok: false };

type SendResult = "sent" | "retry" | "drop";

export function createGuardianReporter(options: GuardianReporterOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = options.baseUrl.replace(/\/+$/, "");
  const queue = createIncidentQueue<IncidentSummary>();
  let flushing: Promise<void> | null = null;

  const headers = (json: boolean): Record<string, string> => ({
    "x-matrix-handle": options.handle,
    authorization: `Bearer ${options.token}`,
    ...(json ? { "content-type": "application/json" } : {}),
  });

  /** Reads at most MAX_RESPONSE_BYTES and cancels the rest; null when the body is too large. */
  async function readBoundedText(response: Response): Promise<string | null> {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch((err: unknown) => {
          options.log(`response cancel failed: ${err instanceof Error ? err.name : "UnknownError"}`);
        });
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  }

  /** Parsed JSON, or null when the body is too large or not JSON. Rejects when the body read fails. */
  async function readBody(response: Response): Promise<unknown> {
    const text = await readBoundedText(response);
    if (text === null) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return null;
      throw err;
    }
  }

  async function send(summary: IncidentSummary): Promise<SendResult> {
    let response: Response;
    try {
      response = await fetchImpl(`${base}/internal/guardian/incidents`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify(summary),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err: unknown) {
      options.log(`incident post failed: ${err instanceof Error ? err.name : "UnknownError"}`);
      return "retry";
    }
    if (response.status >= 500 || response.status === 429 || response.status === 408) {
      options.log(`incident post deferred: HTTP ${response.status}`);
      return "retry";
    }
    if (!response.ok) {
      options.log(`incident rejected: HTTP ${response.status}`);
      return "drop";
    }
    let body: unknown;
    try {
      body = await readBody(response);
    } catch (err: unknown) {
      // The platform dedupes incidents, so resending one whose answer was lost is safe.
      options.log(`incident response unreadable: ${err instanceof Error ? err.name : "UnknownError"}`);
      return "retry";
    }
    const parsed = GuardianIncidentResponseSchema.safeParse(body);
    if (!parsed.success) {
      options.log("incident response invalid");
      return "sent";
    }
    // "inactive" carries a past window end or null, so the watcher ends either way.
    await options.onWindow(parsed.data.windowEndsAt);
    return "sent";
  }

  async function drain(): Promise<void> {
    for (let next = queue.peek(); next; next = queue.peek()) {
      const result = await send(next);
      if (result === "retry") return;
      // The queue may have dropped `next` while the request was in flight.
      if (queue.peek() === next) queue.shift();
    }
  }

  return {
    enqueue(summary: IncidentSummary): void {
      queue.push(summary);
    },
    /** Sends queued summaries in order; stops at the first one that should be retried later. */
    flush(): Promise<void> {
      flushing ??= drain().finally(() => { flushing = null; });
      return flushing;
    },
    queued: () => queue.size(),
    async fetchWindow(): Promise<WindowLookup> {
      try {
        const response = await fetchImpl(`${base}/internal/guardian/window`, {
          method: "GET",
          headers: headers(false),
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
          options.log(`window lookup failed: HTTP ${response.status}`);
          return { ok: false };
        }
        const parsed = GuardianWindowResponseSchema.safeParse(await readBody(response));
        return parsed.success ? { ok: true, windowEndsAt: parsed.data.windowEndsAt } : { ok: false };
      } catch (err: unknown) {
        options.log(`window lookup failed: ${err instanceof Error ? err.name : "UnknownError"}`);
        return { ok: false };
      }
    },
  };
}
