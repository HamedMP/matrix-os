import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createGitHubConnectOAuth } from "../../packages/gateway/src/integrations/github-connect-apps/oauth.js";
import { createGitHubConnectAction, GITHUB_CONNECT_SCOPES } from "../../packages/gateway/src/integrations/github-connect-apps/transport.js";
import { getService } from "../../packages/gateway/src/integrations/registry.js";

const callback = "https://matrix.test/api/integrations/github/oauth/callback";
const config = { clientId: "matrix-fixture", clientSecret: "fixture-secret", redirectUri: callback };
const firstToken = "gho_first";
const nextToken = "gho_second";
const subject = "99082";
const token = { access_token: firstToken, token_type: "bearer", scope: "repo,notifications" };
const credential = { accessToken: firstToken, clientId: config.clientId, scopes: [...GITHUB_CONNECT_SCOPES], subject };
const now = () => 1_798_000_000_000;

function reply(body: unknown, status = 200) { return Response.json(body, { status }); }

describe("GitHub Connect Apps provider", () => {
  it("uses S256 PKCE and verifies the account identity without revealing an OAuth token", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(token))
      .mockResolvedValueOnce(reply({ id: 99082, login: "octocat", email: null }));
    const oauth = createGitHubConnectOAuth({ ...config, fetcher, now });
    const verifier = "z".repeat(43);
    const url = new URL(oauth.authorize("pending-state", verifier));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("state")).toBe("pending-state");
    expect(url.searchParams.get("scope")).toBe("repo notifications");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(url.searchParams.get("redirect_uri")).toBe(callback);
    expect(url.searchParams.has("client_secret")).toBe(false);
    expect(await oauth.exchange("temporary-code", verifier)).toEqual({ subject, email: null, displayName: "octocat", credentials: credential });
    const [[tokenUrl, tokenRequest], [identityUrl, identityRequest]] = fetcher.mock.calls;
    expect(tokenUrl).toBe("https://github.com/login/oauth/access_token");
    expect(Object.fromEntries(tokenRequest!.body as URLSearchParams)).toMatchObject({ code_verifier: verifier, code: "temporary-code" });
    expect(identityUrl).toBe("https://api.github.com/user");
    expect(new Headers(identityRequest?.headers).get("authorization")).toBe(`Bearer ${firstToken}`);
  });

  it.each(["read:user", "repo,delete_repo"])("refuses an unreviewed scope set %s before persisting", async scope => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({ ...token, scope }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(createGitHubConnectOAuth({ ...config, fetcher }).exchange("temporary-code", "z".repeat(43)))
      .rejects.toMatchObject({ code: "consent_required" });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["https://github.com/login/oauth/access_token",
      "https://api.github.com/applications/matrix-fixture/token"]);
  });

  it("rotates expiring OAuth tokens and checks the exact user on explicit long-lived refresh", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({ ...token, access_token: nextToken,
      expires_in: 28800, refresh_token: "ghr_second", refresh_token_expires_in: 15_897_600 }))
      .mockResolvedValueOnce(reply({ scopes: ["repo"], user: { id: 12345 } }));
    const oauth = createGitHubConnectOAuth({ ...config, fetcher, now });
    const prior = { ...credential, refreshToken: "ghr_first", expiresAt: now(), refreshExpiresAt: now() + 100_000 };
    expect(await oauth.refresh(prior)).toMatchObject({ subject, accessToken: nextToken, refreshToken: "ghr_second", expiresAt: now() + 28_800_000 });
    expect(Object.fromEntries(fetcher.mock.calls[0]![1]!.body as URLSearchParams)).toMatchObject({ grant_type: "refresh_token", refresh_token: "ghr_first" });
    await expect(oauth.refresh(credential)).rejects.toMatchObject({ code: "invalid_grant" });
    expect(fetcher.mock.calls[1]![0]).toBe("https://api.github.com/applications/matrix-fixture/token");
  });

  it("prepares an expired grant for revocation without assuming a denied request succeeded", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({}, 404))
      .mockResolvedValueOnce(reply({ ...token, access_token: nextToken, expires_in: 28800, refresh_token: "ghr_second",
        refresh_token_expires_in: 15_897_600 }))
      .mockResolvedValueOnce(reply({}, 422)).mockResolvedValueOnce(reply({ scopes: ["repo"], user: { id: 99082 } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const oauth = createGitHubConnectOAuth({ ...config, fetcher, now });
    const prior = { ...credential, refreshToken: "ghr_first", expiresAt: now(), refreshExpiresAt: now() + 100_000 };
    const prepared = (await oauth.prepareRevocation(prior))!;
    expect(prepared.accessToken).toBe(nextToken);
    await expect(oauth.revoke(prepared)).rejects.toThrow();
    await expect(oauth.revoke(prepared)).resolves.toBeUndefined();
    expect(fetcher.mock.calls[2]![0]).toBe("https://api.github.com/applications/matrix-fixture/grant");
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]!.body))).toEqual({ access_token: nextToken });
  });

  it("rejects refreshable credentials without a GitHub refresh expiry before contacting GitHub", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(token));
    const oauth = createGitHubConnectOAuth({ ...config, fetcher, now });
    const stored = { ...credential, refreshToken: "fixture_refresh_token", expiresAt: now() };

    await expect(oauth.refresh(stored)).rejects.toMatchObject({ code: "consent_required" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

const cases = [
  { id: "list_repos", params: { page: 2, per_page: 5 }, path: "/user/repos", query: { page: "2", per_page: "5", sort: "updated" } },
  { id: "list_issues", params: { repo: "owner/repo", state: "all" }, path: "/repos/owner/repo/issues", query: { state: "all" } },
  { id: "create_issue", params: { repo: "owner/repo", title: "Follow up", body: "Details", labels: "review, later" },
    path: "/repos/owner/repo/issues", body: { title: "Follow up", body: "Details", labels: ["review", "later"] } },
  { id: "list_prs", params: { repo: "owner/repo", page: 2 }, path: "/repos/owner/repo/pulls", query: { page: "2", state: "open" } },
  { id: "get_notifications", params: { all: true, page: 3, per_page: 5 }, path: "/notifications", query: { all: "true", page: "3", per_page: "5" } },
  { id: "get_pr", params: { repo: "owner/repo", pullNumber: 4 }, path: "/repos/owner/repo/pulls/4", result: { number: 4, title: "Work" } },
  ...[
    ["list_pr_reviews", "reviews"], ["list_pr_review_comments", "comments"], ["list_pr_files", "files"], ["list_pr_commits", "commits"],
  ].map(([id, suffix]) => ({ id: id!, params: { repo: "owner/repo", pullNumber: 4, page: 2, perPage: 6 },
    path: `/repos/owner/repo/pulls/4/${suffix}`, query: { page: "2", per_page: "6" } })),
  { id: "list_check_runs", params: { repo: "owner/repo", ref: "feature-1", perPage: 3 }, path: "/repos/owner/repo/commits/feature-1/check-runs",
    query: { page: "1", per_page: "3" }, result: { total_count: 1, check_runs: [{ id: 81 }] } },
];

describe("GitHub action parity", () => {
  it("covers every existing action in the registry", () => {
    expect(new Set(cases.map(item => item.id))).toEqual(new Set(Object.keys(getService("github")!.actions)));
  });

  it.each(cases)("preserves $id verb, inputs, and response", async item => {
    const body = "body" in item ? item.body : undefined;
    const result = "result" in item ? item.result : body ? { number: 15 } : [{ id: 3 }];
    const approve = vi.fn(async () => {});
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (raw, request) => {
      expect(approve).toHaveBeenCalledOnce();
      const target = new URL(String(raw));
      expect(target.origin + target.pathname).toBe(`https://api.github.com${item.path}`);
      expect(request?.redirect).toBe("error");
      expect(new Headers(request?.headers).get("authorization")).toBe(`Bearer ${firstToken}`);
      expect(request?.method).toBe(body ? "POST" : "GET");
      if (body) expect(JSON.parse(String(request?.body))).toEqual(body);
      else expect(Object.fromEntries(target.searchParams)).toEqual("query" in item ? item.query : {});
      return reply(result, body ? 201 : 200);
    });
    await expect(createGitHubConnectAction({ fetcher })(credential, { actionId: item.id, params: item.params, beforeSend: approve })).resolves.toEqual({ data: result });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("refuses an unapproved write, dot-segment repository, or unknown action before sending", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const action = createGitHubConnectAction({ fetcher });
    const params = { repo: "owner/repo", title: "Follow up" };
    await expect(action(credential, { actionId: "create_issue", params, beforeSend: async () => { throw new Error("denied"); } })).rejects.toThrow();
    await expect(action(credential, { actionId: "create_issue", params: { ...params, repo: "owner/.." } })).rejects.toThrow();
    await expect(action(credential, { actionId: "merge_pr", params: {} })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
