import { z } from "zod/v4";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";

const tokenErrors = ["OAUTH_019", "OAUTH_021", "OAUTH_025", "OAUTH_077"];
const errorReply = z.object({ ECODE: z.string().max(64) });

export const CLICKUP_API_ORIGIN = "https://api.clickup.com";

export class ClickUpConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export async function requireClickUpSuccess(response: Response, signal: AbortSignal): Promise<void> {
  if (response.ok) return;
  if (response.status === 401) {
    discardGoogleWorkspaceBody(response.body);
    throw new GoogleWorkspaceOAuthError("invalid_grant");
  }
  if (response.status === 400 || response.status === 403 || response.status === 404) {
    try {
      const error = errorReply.safeParse(await readGoogleWorkspaceJson(response, 16 * 1024, signal));
      if (error.success && tokenErrors.includes(error.data.ECODE)) throw new GoogleWorkspaceOAuthError("invalid_grant");
    } catch (error: unknown) {
      if (error instanceof GoogleWorkspaceOAuthError || signal.aborted) throw error;
      // Preserve the HTTP classification when ClickUp omits its JSON error envelope.
    }
  } else {
    discardGoogleWorkspaceBody(response.body);
  }
  const retryAfter = response.headers.get("retry-after");
  throw new ClickUpConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
}
