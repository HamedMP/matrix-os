// Slack output for the central Guardian: one case per triaged incident and one
// alert per fleet pattern, posted with chat.postMessage. Every model- or
// signal-derived string is escaped for mrkdwn, so it cannot form links,
// mentions or broadcasts, and model text cannot add lines or emphasis that
// would look like case fields. Raw logs never reach this module, and the
// model's diagnosis is redacted before it is posted.

import { redactSensitive } from "./agent/safe-message.js";

export const SLACK_POST_URL = "https://slack.com/api/chat.postMessage";
const POST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const DIAGNOSIS_MAX_CHARS = 1500;
const MAX_EVIDENCE = 10;
const EVIDENCE_REF_MAX = 256;
/** Links already pinned to the PostHog app host upstream; rechecked so none can break out of `<url|label>`. */
const SAFE_LINK = /^https:\/\/[^\s<>|&]+$/;
const LINK_LABELS: Record<string, string> = { posthog_person: "PostHog person", posthog_replay: "PostHog replay" };

export class SlackPostError extends Error {
  constructor(readonly reason: string, options?: ErrorOptions) {
    super(`slack post failed: ${reason}`, options);
    this.name = "SlackPostError";
  }
}

/**
 * Escapes Slack mrkdwn control characters (`&`, `<`, `>`) and breaks bare
 * broadcast keywords. Escaping `<`/`>` turns `<!channel>`, `<@U…>`, `<#C…>`
 * and `<url|label>` into inert text.
 */
export function escapeSlack(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@(channel|here|everyone)\b/gi, "@​$1");
}

const LOOKALIKES: Record<string, string> = { "*": "\u2217", "_": "\uff3f", "~": "\u223c", "`": "\u02cb" };

/** Escaped model text on one line, with mrkdwn emphasis and code characters replaced by lookalikes. */
function inlineModelText(text: string): string {
  return escapeSlack(text.replace(/\s+/g, " ").trim()).replace(/[*_~`]/g, char => LOOKALIKES[char]!);
}

/** Escaped model text inside a code block, which mrkdwn does not format; backticks cannot close it. */
function blockModelText(text: string): string {
  return `\`\`\`${escapeSlack(text).replace(/`/g, LOOKALIKES["`"]!)}\`\`\``;
}

export interface CaseReport {
  /** Identifies the signup in the internal ops channel even before a computer (handle) exists. */
  clerkUserId: string;
  caseId: string;
  handle: string | null;
  phase: string | null;
  errorClass: string;
  diagnosis: string;
  confidence: number | null;
  evidence: readonly { kind: string; ref: string }[];
  /** The exact text sent (or attempted) to the user; null when no send was attempted. */
  sentText: string | null;
  /** Platform delivery status or the case's local outcome. */
  messageStatus: string;
}

function evidenceLine(item: { kind: string; ref: string }): string {
  const label = LINK_LABELS[item.kind];
  if (label && SAFE_LINK.test(item.ref) && item.ref.length <= EVIDENCE_REF_MAX) return `<${item.ref}|${label}>`;
  if (label) return `${label}: (invalid link omitted)`;
  return `${escapeSlack(item.kind.slice(0, 40))}: ${escapeSlack(item.ref.slice(0, EVIDENCE_REF_MAX))}`;
}

export function formatCaseReport(report: CaseReport): string {
  const lines = [
    `*Guardian case* \`${escapeSlack(report.errorClass)}\``,
    `*Handle:* ${report.handle === null ? "(none)" : escapeSlack(report.handle)}`,
    `*User:* ${escapeSlack(report.clerkUserId)} · *Case:* ${escapeSlack(report.caseId)}`,
    `*Phase:* ${report.phase === null ? "(unknown)" : escapeSlack(report.phase)}`,
    `*Diagnosis:* ${inlineModelText(redactSensitive(report.diagnosis).slice(0, DIAGNOSIS_MAX_CHARS))}`,
    `*Confidence:* ${report.confidence === null ? "n/a" : report.confidence.toFixed(2)}`,
  ];
  const evidence = report.evidence.slice(0, MAX_EVIDENCE).map(evidenceLine);
  if (evidence.length > 0) lines.push(`*Evidence:* ${evidence.join(" · ")}`);
  lines.push(report.sentText === null
    ? "*Message to user:* none"
    : `*Message to user:*\n${blockModelText(report.sentText)}`);
  lines.push(`*Status:* ${escapeSlack(report.messageStatus)}`);
  return lines.join("\n");
}

export function formatFleetAlert(errorClass: string, users: number): string {
  const errorClassText = escapeSlack(errorClass);
  return [
    `:rotating_light: *Fleet pattern:* ${users} users hit \`${errorClassText}\` within an hour.`,
    `Per-user cases for this class are paused (user messages continue) until acknowledged: \`POST /fleet/${errorClassText}/ack\``,
  ].join("\n");
}

export interface SlackPoster {
  /** Posts to the configured channel; resolves with the message ts. */
  post(text: string, options?: { threadTs?: string }): Promise<string>;
}

export interface SlackClientOptions {
  token: string;
  channelId: string;
  fetchImpl?: typeof fetch;
}

export function createSlackClient(options: SlackClientOptions): SlackPoster {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    async post(text, postOptions = {}) {
      const body: Record<string, unknown> = {
        channel: options.channelId,
        text,
        unfurl_links: false,
        unfurl_media: false,
      };
      if (postOptions.threadTs) body.thread_ts = postOptions.threadTs;
      let response: Response;
      try {
        response = await fetchImpl(SLACK_POST_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        });
      } catch (err: unknown) {
        throw new SlackPostError("network", { cause: err });
      }
      if (!response.ok) {
        await response.body?.cancel().catch((err: unknown) => {
          console.error("[guardian] slack response discard failed:", err instanceof Error ? err.name : "unknown");
        });
        throw new SlackPostError(`http_${response.status}`);
      }
      let json: unknown;
      try {
        const raw = await response.text();
        if (raw.length > MAX_RESPONSE_BYTES) throw new SlackPostError("oversized_response");
        json = JSON.parse(raw);
      } catch (err: unknown) {
        if (err instanceof SlackPostError) throw err;
        throw new SlackPostError("invalid_response", { cause: err });
      }
      const result = json as { ok?: unknown; ts?: unknown };
      if (result?.ok !== true) throw new SlackPostError("not_ok");
      if (typeof result.ts !== "string" || !/^\d{1,20}\.\d{1,10}$/.test(result.ts)) throw new SlackPostError("invalid_response");
      return result.ts;
    },
  };
}
