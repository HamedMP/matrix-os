/**
 * The main computer's client for the platform's factory Slack routes
 * (`/internal/factory/slack/post`, `/react`). Every outcome is a value, never a
 * throw, so the outbox can apply the retry, 429 and `uncertain` rules:
 * - `posted`: delivered (or a repeat of an already delivered clientMessageId)
 * - `rate_limited`: Slack refused before publishing; retry after the delay
 * - `retry`: nothing was published, or the platform will dedupe a repeat
 * - `uncertain`: the post may exist; never replay it
 * - `rejected`: a permanent refusal (auth, channel, validation)
 */
import {
  FACTORY_RUNTIME_HEADERS, FactorySlackPostResponseSchema, PLATFORM_FACTORY_PATHS,
} from "@matrix-os/contracts/factory";
import { readBoundedText } from "../bounded-body.js";

export type SlackPostOutcome =
  | { kind: "posted"; ts: string; duplicate: boolean }
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "retry" }
  | { kind: "uncertain" }
  | { kind: "rejected"; status: number };

export interface FactorySlackPostInput {
  clientMessageId: string;
  channel: string;
  threadTs?: string;
  text: string;
  /** Post as an AI Employee: its display name and public avatar URL (omitted for factory messages). */
  username?: string;
  iconUrl?: string;
}

export interface FactorySlackClient {
  post(input: FactorySlackPostInput): Promise<SlackPostOutcome>;
  react(input: { channel: string; ts: string; emoji: string }): Promise<boolean>;
}

export interface PlatformFactorySlackClientOptions {
  platformUrl: string;
  runtimeToken: string;
  machineId: string;
  slot: string;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

/** The platform's own Slack call is bounded at 10 s; leave room for it. */
export const FACTORY_SLACK_CLIENT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 16 * 1024;

export function createPlatformFactorySlackClient(options: PlatformFactorySlackClientOptions): FactorySlackClient {
  if (!options.platformUrl || !options.runtimeToken || !options.machineId || !options.slot) {
    throw new Error("Platform factory Slack client is not configured");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((message: string) => console.warn(`[factory-slack] ${message}`));

  async function call(path: string, body: unknown): Promise<{ status: number; headers: Headers; json: unknown } | null> {
    try {
      const response = await fetchImpl(new URL(path, options.platformUrl).toString(), {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.runtimeToken}`,
          [FACTORY_RUNTIME_HEADERS.machineId]: options.machineId,
          [FACTORY_RUNTIME_HEADERS.runtimeSlot]: options.slot,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(FACTORY_SLACK_CLIENT_TIMEOUT_MS),
      });
      // An oversized answer is cut off unread: null JSON, so a 200 maps to `uncertain`.
      const text = await readBoundedText(response, MAX_RESPONSE_BYTES, log);
      let json: unknown = null;
      if (text) {
        try { json = JSON.parse(text); } catch (error: unknown) {
          if (!(error instanceof SyntaxError)) throw error;
          log(`platform answered ${path} with non-JSON (status ${response.status})`);
        }
      }
      return { status: response.status, headers: response.headers, json };
    } catch (error: unknown) {
      log(`platform call ${path} failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      return null;
    }
  }

  return {
    async post(input) {
      const result = await call(PLATFORM_FACTORY_PATHS.slackPost, input);
      // The platform dedupes on clientMessageId, so a lost response is safe to retry.
      if (!result) return { kind: "retry" };
      if (result.status === 200) {
        const parsed = FactorySlackPostResponseSchema.safeParse(result.json);
        return parsed.success ? { kind: "posted", ts: parsed.data.ts, duplicate: parsed.data.duplicate } : { kind: "uncertain" };
      }
      if (result.status === 429) return { kind: "rate_limited", retryAfterSeconds: retryAfter(result.headers.get("retry-after")) };
      if (result.status === 409 && (result.json as { delivery?: unknown } | null)?.delivery === "uncertain") return { kind: "uncertain" };
      if (result.status >= 500) return { kind: "retry" };
      return { kind: "rejected", status: result.status };
    },
    async react(input) {
      const result = await call(PLATFORM_FACTORY_PATHS.slackReact, input);
      return result?.status === 200;
    },
  };
}

function retryAfter(header: string | null): number {
  const seconds = header && /^\d{1,6}$/.test(header) ? Number(header) : 60;
  return Math.min(3600, Math.max(1, seconds));
}
