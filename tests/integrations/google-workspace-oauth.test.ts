import { describe, expect, it, vi } from "vitest";
import { createGoogleWorkspaceOAuth, GOOGLE_WORKSPACE_CALLBACK } from "../../packages/gateway/src/integrations/google-workspace/oauth.js";

const drive = "https://www.googleapis.com/auth/drive";
const options = { clientId: "123-test.apps.googleusercontent.com", clientSecret: "fixture-secret",
  redirectUri: `https://app.example.test${GOOGLE_WORKSPACE_CALLBACK}`, scopes: [drive], now: () => 10_000 };
const token = { access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600,
  token_type: "Bearer", scope: `openid https://www.googleapis.com/auth/userinfo.email ${drive}` };

describe("Google Workspace provider OAuth", () => {
  it("requests PKCE and offline access, and binds the grant to the provider-verified Google subject", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(token)).mockResolvedValueOnce(Response.json({
      sub: "provider-account-123", email: "OWNER@example.test", email_verified: true,
    }));
    const oauth = createGoogleWorkspaceOAuth({ ...options, fetcher });
    const authorize = new URL(oauth.authorize("s".repeat(43), "v".repeat(43)));
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("access_type")).toBe("offline");
    expect(authorize.searchParams.get("scope")?.split(" ")).toEqual(["openid", "email", drive]);
    const result = await oauth.exchange("authorization-code", "v".repeat(43));
    expect(result).toEqual({ subject: "provider-account-123", email: "owner@example.test", credentials: {
      clientId: options.clientId, accessToken: "access-token", refreshToken: "refresh-token", expiresAt: 3_610_000, scopes: [drive],
    } });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(new URLSearchParams(String(init?.body)).get("code_verifier")).toBe("v".repeat(43));
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    const [profileUrl, profile] = fetcher.mock.calls[1]!;
    expect(profileUrl).toBe("https://openidconnect.googleapis.com/v1/userinfo");
    expect(new Headers(profile?.headers).get("authorization")).toBe("Bearer access-token");
  });

  it("rejects insufficient consent before collecting provider data", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...token, scope: "openid email" }));
    const oauth = createGoogleWorkspaceOAuth({ ...options, fetcher });
    await expect(oauth.exchange("authorization-code", "v".repeat(43))).rejects.toMatchObject({ code: "consent_required" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("retains the refresh credential and distinguishes confirmed revocation from transient failure", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ access_token: "new-token", expires_in: 90, token_type: "bearer" }))
      .mockResolvedValueOnce(Response.json({ error: "server_error" }, { status: 503 }))
      .mockResolvedValueOnce(new Response(null));
    const oauth = createGoogleWorkspaceOAuth({ ...options, fetcher });
    const credentials = { clientId: options.clientId, accessToken: "old-token", refreshToken: "refresh-token", expiresAt: 0, scopes: [drive] };
    await expect(oauth.refresh(credentials)).resolves.toEqual({ ...credentials, accessToken: "new-token", expiresAt: 100_000 });
    await expect(oauth.revoke(credentials)).rejects.toMatchObject({ code: "unavailable" });
    await expect(oauth.revoke(credentials)).resolves.toBeUndefined();
    expect(fetcher.mock.calls[2]![0]).toBe("https://oauth2.googleapis.com/revoke");
    expect(new URLSearchParams(String(fetcher.mock.calls[2]![1]?.body)).get("token")).toBe("refresh-token");
  });
});
