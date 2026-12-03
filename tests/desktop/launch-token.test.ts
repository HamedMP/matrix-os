import { describe, expect, it, vi } from "vitest";
import { requestAppLaunchToken, resolveAppLaunchUrl } from "@desktop/main/embeds/app-launch";

describe("resolveAppLaunchUrl", () => {
  const gatewayOrigin = "https://gateway.test";
  const fresh = (launchUrl = "/apps/notes/?launch=abc") => ({ launchUrl, expiresAt: Date.now() + 120_000 });

  it("resolves a fresh session-token launch against the gateway origin", async () => {
    const fetchToken = vi.fn(async () => fresh());
    await expect(resolveAppLaunchUrl({ gatewayOrigin, slug: "notes", appIdentity: "notes", fetchToken }))
      .resolves.toEqual({ ok: true, url: "https://gateway.test/apps/notes/?launch=abc" });
    expect(fetchToken).toHaveBeenCalledOnce();
  });

  it("fetches a launch URL for every load, because each works once", async () => {
    const fetchToken = vi.fn(async () => fresh());
    await resolveAppLaunchUrl({ gatewayOrigin, slug: "notes", appIdentity: "notes", fetchToken });
    await resolveAppLaunchUrl({ gatewayOrigin, slug: "notes", appIdentity: "notes", fetchToken });
    expect(fetchToken).toHaveBeenCalledTimes(2);
  });

  it("refuses a launch URL that leaves the gateway origin", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(resolveAppLaunchUrl({ gatewayOrigin, slug: "evil", appIdentity: "evil",
      fetchToken: async () => fresh("//attacker.test/apps/evil/") }))
      .resolves.toEqual({ ok: false, state: "failed" });
  });

  it("maps a rejected owner credential to auth-required and anything else to failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(resolveAppLaunchUrl({ gatewayOrigin, slug: "notes", appIdentity: "notes",
      fetchToken: () => requestAppLaunchToken(async () => ({ status: 401, body: "" })) }))
      .resolves.toEqual({ ok: false, state: "auth-required" });
    await expect(resolveAppLaunchUrl({ gatewayOrigin, slug: "notes", appIdentity: "notes",
      fetchToken: async () => { throw new TypeError("net::ERR_CONNECTION_REFUSED"); } }))
      .resolves.toEqual({ ok: false, state: "failed" });
  });
});
