/**
 * The host's side of publishing (spec 2797 → Sharing and publishing). A
 * publish is two requests around the host publish prompt: the first opens
 * the prompt (202 with its trust id), the owner's press there makes the
 * gateway send `trust.resolved` with a one-time token on this socket, and the
 * second request carries that token. Nothing is sent without the press; a
 * cancel or an expired prompt ends the publish.
 *
 * At most 8 publishes wait for their prompt at once; the oldest is cancelled
 * past that. Gateway words are never shown: each failure code maps to the
 * host's own sentence.
 */
import { gatewayHref } from "../host/gateway-href";
import type { BlackboardSocket } from "./socket";
import { logFailure } from "./messages";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_PENDING = 8;

export type PublishOutcome = { kind: "published"; url: string } | { kind: "cancelled" } | { kind: "failed"; message: string };

export const PUBLISH_FAILED = "That could not be published. Try again in a moment.";
const FAILURES: Record<string, string> = {
  contrast: "Some text in this theme is too faint to publish. Change the theme first.",
  limit: "You have reached the publishing limit.",
  invalid: "This cannot be published.",
  unavailable: "Publishing is not available here.",
};

const PAGE_URL = /^https:\/\/matrix\.page\/[A-Za-z0-9/_-]{1,120}$/;
const GALLERY_URL = /^\/api\/blackboard\/gallery\/gal_[a-f0-9]{24}$/;

interface Pending {
  path: string;
  body: Record<string, unknown>;
  settle(outcome: PublishOutcome): void;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch (error) {
    logFailure("publish reply", error);
    return {};
  }
}

export class PublishClient {
  private readonly pending = new Map<string, Pending>();
  private unlisten: (() => void) | null = null;

  constructor(private readonly options: { gatewayUrl: string; socket: Pick<BlackboardSocket, "listen"> }) {}

  /** Publishes waiting for the owner's answer in the host prompt. */
  get waiting(): number {
    return this.pending.size;
  }

  start(): void {
    this.unlisten ??= this.options.socket.listen((event) => {
      if (event.kind !== "frame" || event.frame.type !== "trust.resolved") return;
      const entry = this.pending.get(event.frame.id);
      if (!entry) return;
      this.pending.delete(event.frame.id);
      if (event.frame.outcome !== "approved" || !event.frame.token) return entry.settle({ kind: "cancelled" });
      void this.confirm(entry, event.frame.token);
    });
  }

  /** `link` publishes a matrix.page page; `gallery` shares the view's design. */
  view(viewId: string, visibility: "link" | "gallery"): Promise<PublishOutcome> {
    return this.begin(`/api/blackboard/views/${encodeURIComponent(viewId)}/publish`, { visibility });
  }

  space(): Promise<PublishOutcome> {
    return this.begin("/api/blackboard/space/publish", { visibility: "gallery" });
  }

  dispose(): void {
    this.unlisten?.();
    this.unlisten = null;
    for (const entry of this.pending.values()) entry.settle({ kind: "cancelled" });
    this.pending.clear();
  }

  private async begin(path: string, body: Record<string, unknown>): Promise<PublishOutcome> {
    let response: Response;
    try {
      response = await this.post(path, body);
    } catch (error) {
      logFailure("publish", error);
      return { kind: "failed", message: PUBLISH_FAILED };
    }
    const reply = await readJson(response);
    if (response.status !== 202 || typeof reply.trustId !== "string") return this.outcome(response, reply);
    const trustId = reply.trustId;
    return new Promise<PublishOutcome>((resolve) => {
      if (this.pending.size >= MAX_PENDING) {
        const [oldest, entry] = this.pending.entries().next().value!;
        this.pending.delete(oldest);
        entry.settle({ kind: "cancelled" });
      }
      this.pending.set(trustId, { path, body, settle: resolve });
    });
  }

  private async confirm(entry: Pending, token: string): Promise<void> {
    try {
      const response = await this.post(entry.path, { ...entry.body, confirmToken: token });
      entry.settle(this.outcome(response, await readJson(response)));
    } catch (error) {
      logFailure("publish confirm", error);
      entry.settle({ kind: "failed", message: PUBLISH_FAILED });
    }
  }

  private outcome(response: Response, reply: Record<string, unknown>): PublishOutcome {
    const url = typeof reply.url === "string" ? reply.url : "";
    if (response.ok && (PAGE_URL.test(url) || GALLERY_URL.test(url))) return { kind: "published", url };
    const code = typeof reply.code === "string" ? reply.code : "";
    return { kind: "failed", message: Object.hasOwn(FAILURES, code) ? FAILURES[code]! : PUBLISH_FAILED };
  }

  private post(path: string, body: Record<string, unknown>): Promise<Response> {
    return fetch(gatewayHref(this.options.gatewayUrl, path), {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }
}
