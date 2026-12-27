import { FIGMA_SERVICE_ID } from "@matrix-os/contracts/figma-integration";
import { ClickUpConnectError } from "./clickup-connect-apps/http.js";
import { TodoistConnectError } from "./todoist-connect-apps/transport.js";
import { HubSpotConnectError } from "./hubspot-connect-apps/transport.js";
import { StripeConnectError } from "./stripe-connect-apps/transport.js";
import { XeroConnectError } from "./xero-connect-apps/transport.js";
import { QuickBooksConnectError } from "./quickbooks-connect-apps/transport.js";
import { ZoomConnectError } from "./zoom-connect-apps/transport.js";
import { XConnectError } from "./x-connect-apps/transport.js";
import { BoxConnectError } from "./box-connect-apps/transport.js";
import { IntercomConnectError } from "./intercom-connect-apps/transport.js";
import { ZendeskConnectError } from "./zendesk-connect-apps/http.js";
import { DiscordConnectError } from "./discord-connect-apps/http.js";
import { DropboxConnectError } from "./dropbox-connect-apps/transport.js";
import { JiraConnectError } from "./jira-connect-apps/transport.js";
import { NativeGmailHistoryExpiredError } from "./native-gmail/request.js";
import type { Context } from "hono";
import type { PlatformDb } from "../platform-db.js";
import { IntegrationActionNotImplementedError } from "./action-execution.js";
import { GoogleCollectionRefusedError } from "./collection-hook.js";
import { DriveContentError } from "./drive-content.js";
import type { IntegrationActionRisk } from "./types.js";
import { WORKSPACE_RECONNECT } from "./google-workspace/legacy.js";
import { GoogleWorkspaceOAuthError } from "./google-workspace/oauth.js";
import { GitHubConnectError } from "./github-connect-apps/transport.js";
import { SlackConnectError } from "./slack-connect-apps/transport.js";

/** SDK errors can carry mailbox bodies, credentials, and arbitrary names/causes.
 * Only fixed operation/classification labels may enter these diagnostics. */
function logFailure(operation: "usage_update" | "action", classification: "failure" | "non_error_failure" | "unimplemented" | "timeout" | "connection"): void {
  console.error("[integrations] operation failed", { operation, classification });
}

export function isConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return msg.includes("econnrefused") || msg.includes("enotfound") || msg.includes("enetunreach");
}

export function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "AbortError" || err.name === "TimeoutError" || err.message.includes("timed out");
}

// Pipedream SDK throws PipedreamError { statusCode, rawResponse }, while legacy
// callers and test doubles may use { status, headers }.
export function getErrorStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { statusCode?: number; status?: number; rawResponse?: { status?: number } };
  return e.statusCode ?? e.status ?? e.rawResponse?.status;
}

export function getRetryAfterSeconds(err: unknown, fallback = 60): number {
  if (!err || typeof err !== "object") return fallback;
  const e = err as {
    headers?: Record<string, string> | { get?: (k: string) => string | null };
    rawResponse?: { headers?: { get?: (k: string) => string | null } };
  };
  let raw: string | null | undefined;
  if (e.rawResponse?.headers?.get) {
    raw = e.rawResponse.headers.get("retry-after");
  } else if (e.headers && typeof (e.headers as { get?: unknown }).get === "function") {
    raw = (e.headers as { get: (k: string) => string | null }).get("retry-after");
  } else if (e.headers && typeof e.headers === "object") {
    raw = (e.headers as Record<string, string>)["retry-after"];
  }
  const parsed = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Shared post-provider response classification and usage accounting for /call and /read-call. */
export async function integrationActionSuccess(c: Context, input: {
  db: Pick<PlatformDb, "touchServiceUsage">;
  connectionId: string;
  service: string;
  action: string;
  data: unknown;
  summary?: string;
  /** The catalog action's closed risk class; decides whether release may withhold the result. */
  risk: IntegrationActionRisk;
  beforeRelease?: () => Promise<void>;
}): Promise<Response> {
  const { db, connectionId, service, action, data, summary } = input;
  try {
    await db.touchServiceUsage(connectionId);
  } catch (err: unknown) {
    // Usage metadata is best effort after the provider has already succeeded.
    // Losing that result would encourage the caller to repeat the action.
    logFailure("usage_update", err instanceof Error ? "failure" : "non_error_failure");
  }
  // Authority refusal must propagate after best-effort usage accounting for
  // reads, where withholding the data is the point. A write or destructive
  // action has already taken effect. A content-free receipt avoids repeating
  // the effect while withholding the provider payload and summary.
  try {
    await input.beforeRelease?.();
  } catch (err: unknown) {
    if (input.risk !== "write" && input.risk !== "destructive") throw err;
    console.warn("[integrations] release refused after completed action", {
      service, action, risk: input.risk, errorClass: err instanceof Error ? "Error" : "UnknownError",
    });
    return c.json({ data: { status: "completed", resultWithheld: true }, service, action });
  }
  return c.json({ data, service, action, ...(summary ? { summary } : {}) });
}

/** Preserve general call's safe provider failure mapping for scoped reads. */
export function integrationActionFailure(c: Context, err: unknown, service: string, _action: string): Response {
  if (err instanceof GoogleWorkspaceOAuthError && err.code === "consent_required") return c.json(WORKSPACE_RECONNECT, 409);
  if ((err instanceof BoxConnectError || err instanceof DiscordConnectError || err instanceof JiraConnectError
    || err instanceof DropboxConnectError || err instanceof ZendeskConnectError || err instanceof IntercomConnectError || err instanceof ClickUpConnectError || err instanceof TodoistConnectError || err instanceof HubSpotConnectError || err instanceof StripeConnectError || err instanceof XeroConnectError || err instanceof QuickBooksConnectError || err instanceof ZoomConnectError || err instanceof XConnectError) && err.status === 403) return c.json({ error: "Integration permission denied" }, 403);
  if (err instanceof GoogleCollectionRefusedError) return c.json({ error: "Integration service unavailable" }, 503);
  if (err instanceof NativeGmailHistoryExpiredError) {
    return c.json({ error: "Mailbox history expired. Run a bounded resync before continuing.", code: err.code, resync_required: true }, 409);
  }
  if (err instanceof DriveContentError) {
    const messages = {
      unsupported_file_type: "This file type cannot be read as text. Choose a text file or a supported document export.",
      file_too_large: "This file exceeds the 512 KiB text-read limit.",
      file_access_denied: "File content access was denied. Check the account permissions and download restrictions.",
      file_not_found: "The file could not be found for this account.",
      rate_limited: "Too many requests. Please try again later.",
      read_failed: "File content could not be read. Please try again later.",
    };
    const status = err.code === "rate_limited" ? 429 : err.code === "unsupported_file_type" ? 422
      : err.code === "file_too_large" ? 413 : err.code === "file_access_denied" ? 403 : err.code === "file_not_found" ? 404 : 502;
    return c.json({ error: messages[err.code], code: err.code }, status);
  }
  if (err instanceof IntegrationActionNotImplementedError) {
    logFailure("action", "unimplemented");
    return c.json({ error: "Action not available" }, 501);
  }
  if ((err instanceof SlackConnectError || err instanceof GitHubConnectError) && err.status === 403) {
    return c.json({ error: "Integration access denied. Check the connected account's permissions." }, 403);
  }
  const upstreamStatus = getErrorStatusCode(err);
  if (service === FIGMA_SERVICE_ID && upstreamStatus === 403) {
    return c.json({ error: "File access was denied. Check the connected account's permissions." }, 403);
  }
  if (upstreamStatus === 429) {
    const retryAfter = getRetryAfterSeconds(err);
    return c.json(
      { error: "Rate limited by provider. Please try again later.", retry_after: retryAfter },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }
  // A conditional write (If-Match) the provider refused because the item
  // changed: nothing was written, and the caller must reload before retrying.
  if (upstreamStatus === 412) return c.json({ error: "This item changed. Reload it and try again.", code: "conflict" }, 412);
  if (isTimeoutError(err)) {
    logFailure("action", "timeout");
    return c.json({ error: "Integration call timed out" }, 504);
  }
  if (isConnectionError(err)) {
    logFailure("action", "connection");
    return c.json({ error: "Integration service unavailable" }, 503);
  }
  logFailure("action", err instanceof Error ? "failure" : "non_error_failure");
  return c.json({ error: "Integration call failed" }, 502);
}
