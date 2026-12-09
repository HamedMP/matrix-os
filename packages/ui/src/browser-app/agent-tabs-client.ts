import {
  BrowserAgentTabEventSchema,
  BrowserAgentTabIdSchema,
  BrowserAgentTabListSchema,
  type BrowserAgentTabEvent,
  type BrowserAgentTabList,
} from "@matrix-os/contracts";
import type { z } from "zod/v4";
import { createCanonicalChatSseParser } from "../canonical-chat-event-source.js";

const REQUEST_TIMEOUT_MS = 15_000;
const WATCH_TIMEOUT_MS = 310_000;
const MAX_REMEMBERED_TABS = 128;

export type BrowserAgentTabsErrorCode =
  | "unauthorized" | "forbidden" | "invalid_request" | "not_found"
  | "body_too_large" | "control_conflict" | "resync_required" | "unavailable" | "invalid_response";

export class BrowserAgentTabsError extends Error {
  constructor(readonly code: BrowserAgentTabsErrorCode, readonly status?: number, options?: ErrorOptions) {
    super(code, options);
    this.name = "BrowserAgentTabsError";
  }
}

export interface BrowserAgentTabsWatchOptions {
  signal?: AbortSignal;
  afterRevision?: number;
}

export interface BrowserAgentTabsClient {
  list(): Promise<BrowserAgentTabList>;
  takeControl(tabId: string): Promise<BrowserAgentTabEvent>;
  handBack(tabId: string): Promise<BrowserAgentTabEvent>;
  /** Resolves on cancellation or EOF. Reconnect with the last delivered revision. */
  subscribe(onEvent: (event: BrowserAgentTabEvent) => void, options?: BrowserAgentTabsWatchOptions): Promise<void>;
}

const httpErrors: Partial<Record<number, BrowserAgentTabsErrorCode>> = {
  400: "invalid_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "control_conflict",
  413: "body_too_large",
};

export function createBrowserAgentTabsClient(
  gatewayUrl: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): BrowserAgentTabsClient {
  const base = `${gatewayUrl.replace(/\/$/, "")}/api/ws9/browser/agent-tabs`;

  async function request(path: string, init: RequestInit & { signal: AbortSignal }): Promise<Response> {
    let response: Response;
    try {
      response = await fetchFn(`${base}${path}`, { ...init, cache: "no-store", redirect: "error" });
    } catch (error) {
      throw new BrowserAgentTabsError("unavailable", undefined, { cause: error });
    }
    if (!response.ok) {
      void response.body?.cancel().catch((error: unknown) => {
        console.warn("[agent-tabs] Response cancellation failed", error instanceof Error ? error.name : "UnknownError");
      });
      const { status } = response;
      throw new BrowserAgentTabsError(
        path === "/events" && status === 409 ? "resync_required" : httpErrors[status] ?? "unavailable",
        status,
      );
    }
    return response;
  }

  async function json<T>(path: string, method: "GET" | "POST", schema: z.ZodType<T>): Promise<T> {
    const response = await request(path, { method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    try {
      return schema.parse(await response.json());
    } catch (error) {
      throw new BrowserAgentTabsError("invalid_response", response.status, { cause: error });
    }
  }

  async function control(tabId: string, action: "take-control" | "hand-back") {
    if (!BrowserAgentTabIdSchema.safeParse(tabId).success) throw new BrowserAgentTabsError("invalid_request");
    return json(`/${encodeURIComponent(tabId)}/${action}`, "POST", BrowserAgentTabEventSchema);
  }

  return {
    list: () => json("", "GET", BrowserAgentTabListSchema),
    takeControl: (tabId) => control(tabId, "take-control"),
    handBack: (tabId) => control(tabId, "hand-back"),
    async subscribe(onEvent, { signal, afterRevision } = {}) {
      if (signal?.aborted) return;
      if (!BrowserAgentTabEventSchema.shape.revision.optional().safeParse(afterRevision).success) {
        throw new BrowserAgentTabsError("invalid_request");
      }
      const lifetime = AbortSignal.timeout(WATCH_TIMEOUT_MS);
      const watchSignal = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
      let response: Response;
      try {
        response = await request("/events", {
          method: "GET",
          signal: watchSignal,
          headers: {
            accept: "text/event-stream",
            ...(afterRevision === undefined ? {} : { "last-event-id": String(afterRevision) }),
          },
        });
      } catch (error) {
        if (signal?.aborted) return;
        throw error;
      }
      const reader = response.body?.getReader();
      if (!reader) throw new BrowserAgentTabsError("invalid_response", response.status);
      const cancel = () => {
        void reader.cancel().catch((error: unknown) => {
          console.warn("[agent-tabs] Watch cancellation failed", error instanceof Error ? error.name : "UnknownError");
        });
      };
      watchSignal.addEventListener("abort", cancel, { once: true });
      // Keep recent tab revisions, including removals, so duplicates cannot
      // recreate a retired tab. Evict old keys as the owner visits more tabs.
      const lastSeen = new Map<string, number>();
      const parser = createCanonicalChatSseParser({
        onActivity: () => {},
        onData(data) {
          const event = BrowserAgentTabEventSchema.parse(JSON.parse(data));
          const key = `${event.computerId}:${event.tabId}`;
          if (event.revision <= (lastSeen.get(key) ?? afterRevision ?? -1)) return;
          lastSeen.delete(key);
          lastSeen.set(key, event.revision);
          if (lastSeen.size > MAX_REMEMBERED_TABS) lastSeen.delete(lastSeen.keys().next().value!);
          onEvent(event);
        },
      });

      try {
        if (response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "text/event-stream") {
          throw new BrowserAgentTabsError("invalid_response", response.status);
        }
        while (!watchSignal.aborted) {
          const { value, done } = await reader.read().catch((error: unknown) => {
            throw new BrowserAgentTabsError("unavailable", undefined, { cause: error });
          });
          if (watchSignal.aborted) break;
          try {
            if (done) {
              parser.finish();
              break;
            }
            parser.push(value);
          } catch (error) {
            throw new BrowserAgentTabsError("invalid_response", response.status, { cause: error });
          }
        }
      } catch (error) {
        if (!signal?.aborted) throw error;
      } finally {
        watchSignal.removeEventListener("abort", cancel);
        cancel();
        reader.releaseLock();
      }
    },
  };
}
