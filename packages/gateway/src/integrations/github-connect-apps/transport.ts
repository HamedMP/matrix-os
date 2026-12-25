import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";

export const GITHUB_API_ORIGIN = "https://api.github.com";
export const GITHUB_CONNECT_SCOPES = ["repo", "notifications"] as const;
export const GITHUB_API_HEADERS = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
export const githubAccessToken = z.string().max(512).regex(/^gho_[A-Za-z0-9]+$/);
const maxBytes = 4 * 1024 * 1024;
const maxWriteBytes = 64 * 1024;
const actions = new Set([
  "list_repos", "list_issues", "create_issue", "list_prs", "get_notifications", "get_pr", "list_pr_reviews",
  "list_pr_review_comments", "list_pr_files", "list_pr_commits", "list_check_runs",
]);
const objectResponseActions = new Set(["create_issue", "get_pr", "list_check_runs"]);
const apiObject = z.looseObject({});
const checkRuns = z.looseObject({ total_count: z.number().int().nonnegative(), check_runs: z.array(apiObject) });

export class GitHubConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function githubConnectDeadline(caller?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

export function githubConnectFetch(fetcher: typeof fetch, url: string, init: RequestInit, signal: AbortSignal) {
  return withinIntegrationDeadline(() => fetcher(url, { ...init, redirect: "error", signal }), signal);
}

function providerFailure(response: Response): never {
  discardGoogleWorkspaceBody(response.body);
  if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
  const retryAfter = response.headers.get("Retry-After");
  if (response.status === 429 || (response.status === 403 && (retryAfter || response.headers.get("X-RateLimit-Remaining") === "0"))) {
    throw new GitHubConnectError(429, retryAfter && /^\d{1,5}$/.test(retryAfter) ? { "retry-after": retryAfter } : undefined);
  }
  throw new GitHubConnectError([403, 404, 422].includes(response.status) ? response.status : 502);
}

export function createGitHubConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  const registry = getService("github")!.actions;
  return async (credential, { actionId, params = {}, beforeSend, signal: caller }) => {
    if (!actions.has(actionId)) throw new GitHubConnectError(400);
    const action = registry[actionId];
    if (!action?.directApi || !validateActionParams(action, params).valid) throw new GitHubConnectError(400);
    // GitHub normalizes requested scopes and accepts repo for Notifications too.
    if (!githubAccessToken.safeParse(credential.accessToken).success || !credential.scopes.includes("repo")) throw new GitHubConnectError(403);
    const { method, url, mapParams, mapBody, staticHeaders } = action.directApi;
    const endpoint = new URL(typeof url === "function" ? url(params) : url);
    if (endpoint.origin !== GITHUB_API_ORIGIN || endpoint.username || endpoint.password || endpoint.hash || endpoint.search) {
      throw new GitHubConnectError();
    }
    const query = mapParams?.(params);
    if (query) endpoint.search = new URLSearchParams(query).toString();
    const body = mapBody ? JSON.stringify(mapBody(params)) : undefined;
    const write = action.risk === "write";
    if (method !== (write ? "POST" : "GET") || (write && !beforeSend) || (body && Buffer.byteLength(body) > maxWriteBytes)) {
      throw new GitHubConnectError(400);
    }
    const admission = githubConnectDeadline(caller);
    await withinIntegrationDeadline(async () => beforeSend?.(), admission);
    admission.throwIfAborted();
    // Once a mutation is dispatched, wait for the provider outcome under its own deadline.
    const signal = write ? githubConnectDeadline() : admission;
    const response = await githubConnectFetch(fetcher, endpoint.href, { method, body, headers: {
      ...GITHUB_API_HEADERS, ...staticHeaders, Authorization: `Bearer ${credential.accessToken}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    } }, signal);
    if (!response.ok) providerFailure(response);
    const data = await readGoogleWorkspaceJson(response, maxBytes, signal);
    const schema = actionId === "list_check_runs" ? checkRuns : objectResponseActions.has(actionId) ? apiObject : z.array(apiObject);
    if (!schema.safeParse(data).success) throw new GitHubConnectError();
    return { data };
  };
}
