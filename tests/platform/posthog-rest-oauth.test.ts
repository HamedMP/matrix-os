import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import * as crypto from "../../packages/gateway/src/integrations/custom-mcp/crypto.js";
import { createPostHogRestBroker } from "../../packages/platform/src/posthog-rest-broker.js";
import { createPostHogRestOAuth, type PostHogRestRow, type PostHogRestStore } from "../../packages/platform/src/posthog-rest-oauth.js";

const owner = "10000000-0000-4000-8000-000000000001";
const stranger = "10000000-0000-4000-8000-000000000002";
const subject = "10000000-0000-4000-8000-000000000003";
const organization = "10000000-0000-4000-8000-000000000004";
const connectionId = "10000000-0000-4000-8000-000000000005";
const redirectUri = "https://api.matrix.test/oauth/callback";
const providerGrant = { access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600,
  token_type: "Bearer", scope: "openid project:read query:read insight:write", scoped_teams: [7],
  scoped_organizations: [organization], posthog_region: "eu" };

function fixture() {
  const row: PostHogRestRow & { enabled: boolean } = { id: connectionId, status: "auth_required", user_id: owner, revision: 1,
    preset_id: "posthog_rest_eu", url: "https://eu.posthog.com", auth_mode: "oauth", name: "PostHog EU API",
    encrypted_credentials: null, discovered_at: null, created_at: new Date("2026-11-30"), enabled: false };
  let deleted = false;
  let now = Date.parse("2026-12-01");
  const db: PostHogRestStore = {
    getCustomMcpServerForBroker: async (id, uid) => !deleted && id === connectionId && uid === owner ? { ...row } : null,
    getCustomMcpPresetForBroker: async (preset, uid) => !deleted && preset === row.preset_id && uid === owner ? { ...row } : null,
    createCustomMcpServer: async () => ({ id: connectionId, revision: row.revision }),
    updateCustomMcpServer: async (id, uid, revision, patch) => {
      if (deleted || id !== connectionId || uid !== owner || row.revision !== revision
        || row.encrypted_credentials !== patch.expectedEncryptedCredentials) return null;
      Object.assign(row, { revision: revision + 1, encrypted_credentials: patch.encryptedCredentials ?? row.encrypted_credentials,
        status: patch.status ?? row.status, discovered_at: patch.discoveredAt ?? row.discovered_at,
        enabled: patch.enabled ?? row.enabled, name: patch.name ?? row.name });
      return { id, revision: row.revision };
    },
    updateCustomMcpCredentialsIfCurrent: async (id, uid, revision, expected, encrypted) => {
      if (deleted || id !== connectionId || uid !== owner || revision !== row.revision || expected !== row.encrypted_credentials) return false;
      row.encrypted_credentials = encrypted;
      return true;
    },
    deleteCustomMcpServer: async () => { throw new Error("must delete under revision fence"); },
    deleteCustomMcpServerIfRevision: async (id, uid, revision) => {
      if (id !== connectionId || uid !== owner || revision !== row.revision) return false;
      deleted = true;
      return true;
    },
  };
  let grant = providerGrant;
  let currentSubject = subject;
  let blockRevocation = false;
  const fetcher = vi.fn<typeof fetch>(async url => {
    switch (new URL(String(url)).pathname) {
      case "/oauth/token/": return Response.json(grant);
      case "/oauth/userinfo/": return Response.json({ sub: currentSubject });
      case "/oauth/revoke/": return new Response(null, { status: blockRevocation ? 503 : 200 });
      case "/api/projects/7/": return Response.json({ id: 7, organization });
      case "/api/projects/7/insights/33/": return Response.json({ id: 33, name: "Updated" });
      default: throw new Error("Unexpected outbound request");
    }
  });
  const oauth = createPostHogRestOAuth({ db, redirectUri, credentialCrypto: crypto, encryptionKey: Buffer.alloc(32, 54),
    clients: { eu: { clientId: "eu-matrix-rest", clientSecret: "fixture-secret" } }, fetcher, now: () => now });
  const assertAllowed = vi.fn(async () => {});
  const broker = createPostHogRestBroker({ db, oauth, fetcher, assertAllowed });
  const start = async () => new URL(await oauth.start(owner, "eu"));
  const complete = async () => oauth.complete((await start()).searchParams.get("state")!, "provider-code");
  return { db, row, oauth, broker, start, complete, fetcher, assertAllowed,
    changeSubject: () => { currentSubject = stranger; },
    setGrant: (value: typeof providerGrant) => { grant = value; },
    advance: (elapsed: number) => { now += elapsed; },
    forbidRevocation: (block: boolean) => { blockRevocation = block; } };
}

describe("Matrix PostHog regional REST consent", () => {
  it("uses regional PKCE and a one-use connection state", async () => {
    const f = fixture();
    const authorization = await f.start();
    expect(authorization.origin + authorization.pathname).toBe("https://eu.posthog.com/oauth/authorize/");
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("client_id")).toBe("eu-matrix-rest");
    const state = authorization.searchParams.get("state")!;
    const completions = await Promise.allSettled([f.oauth.complete(state, "provider-code"), f.oauth.complete(state, "provider-code")]);
    expect(completions.filter(outcome => outcome.status === "fulfilled")).toEqual([{ status: "fulfilled", value: { serverId: connectionId } }]);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = f.fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://eu.posthog.com/oauth/token/");
    const form = init?.body as URLSearchParams;
    expect(form.get("client_secret")).toBe("fixture-secret");
    expect(form.get("redirect_uri")).toBe(redirectUri);
    expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(authorization.searchParams.get("code_challenge"));
    expect(f.row.encrypted_credentials).not.toContain("access-token");
    expect(f.row.status).toBe("ready");
  });

  it("rejects tokens issued for a different region and prevents account switches at reconnect", async () => {
    const f = fixture();
    f.setGrant({ ...providerGrant, posthog_region: "us" });
    await expect(f.complete()).rejects.toMatchObject({ code: "rejected" });
    expect(f.fetcher).toHaveBeenCalledOnce();
    f.setGrant(providerGrant);
    await f.complete();
    f.changeSubject();
    f.setGrant({ ...providerGrant, access_token: "new-access", refresh_token: "new-refresh" });
    await expect(f.complete()).rejects.toMatchObject({ code: "account_mismatch" });
    expect(f.row.status).toBe("ready");
    expect(await f.oauth.resolveGrant(owner, connectionId, "eu", f.row.revision)).toMatchObject({ accessToken: providerGrant.access_token });
  });

  it("refuses a stale owner, wrong region, or project outside the reported grant", async () => {
    const f = fixture();
    await f.complete();
    const call = { userId: owner, connectionId, actionId: "update_insight", params: { region: "eu", projectId: 7, insightId: 33, name: "Updated" } };
    f.fetcher.mockClear();
    await expect(f.broker.callApproved({ ...call, userId: stranger })).rejects.toMatchObject({ code: "forbidden" });
    await expect(f.broker.callApproved({ ...call, params: { ...call.params, region: "us" } })).rejects.toMatchObject({ code: "forbidden" });
    await expect(f.broker.callApproved({ ...call, params: { ...call.params, projectId: 8 } })).rejects.toMatchObject({ code: "forbidden" });
    expect(f.fetcher).not.toHaveBeenCalled();
    await expect(f.broker.callApproved(call, f.row.revision)).resolves.toEqual({ id: 33, name: "Updated" });
    expect(f.fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ["https://eu.posthog.com/api/projects/7/", "GET"], ["https://eu.posthog.com/api/projects/7/insights/33/", "PATCH"],
    ]);
  });

  it("requires reconnect when a refresh widens project scope and fences retryable provider revocation", async () => {
    const f = fixture();
    await f.complete();
    f.advance(60 * 60_000);
    f.setGrant({ ...providerGrant, access_token: "new-access", scoped_teams: [] });
    await expect(f.oauth.resolveGrant(owner, connectionId, "eu", f.row.revision)).rejects.toMatchObject({ code: "rejected" });
    expect(f.row.status).toBe("action_required");
    f.forbidRevocation(true);
    await expect(f.oauth.disconnect(owner, connectionId)).rejects.toMatchObject({ code: "provider" });
    expect(f.row.enabled).toBe(false);
    expect(f.row.encrypted_credentials).not.toBeNull();
    f.forbidRevocation(false);
    await expect(f.oauth.disconnect(owner, connectionId)).resolves.toBe(true);
    expect(await f.db.getCustomMcpServerForBroker(connectionId, owner)).toBeNull();
  });
});
