import { describe, it, expect, vi, beforeEach } from "vitest";
import { createClerkAuth, type ClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { applyAppDomainRuntimeAssetCacheHeaders } from "../../packages/platform/src/session-routing-proxy.js";

describe("app-domain icon caching", () => {
  it("uses a one-year private cache only when the requested icon version matches the response", () => {
    const current = new Headers({ etag: '"mtime-size"' });
    applyAppDomainRuntimeAssetCacheHeaders(
      current,
      "/icons/custom-brand.png",
      "https://app.matrix-os.com/icons/custom-brand.png?v=mtime-size",
      200,
    );
    expect(current.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(current.get("vary")).toBe("Accept-Encoding");

    const stale = new Headers({ etag: '"new-version"' });
    applyAppDomainRuntimeAssetCacheHeaders(
      stale,
      "/icons/custom-brand.png",
      "https://app.matrix-os.com/icons/custom-brand.png?v=old-version",
      200,
    );
    expect(stale.get("cache-control")).toBe("private, max-age=86400");
    expect(stale.get("vary")).toBe("Cookie, Accept-Encoding");
  });

  it("keeps content-addressed icons cacheable across session cookie rotation", () => {
    const headers = new Headers({ etag: '"mtime-size"', vary: "Cookie, Origin" });
    applyAppDomainRuntimeAssetCacheHeaders(
      headers,
      "/icons/custom-brand.png",
      "https://app.matrix-os.com/icons/custom-brand.png?v=mtime-size",
      200,
    );
    expect(headers.get("vary")).toBe("Origin, Accept-Encoding");

    const unversioned = new Headers({ etag: '"mtime-size"' });
    applyAppDomainRuntimeAssetCacheHeaders(
      unversioned,
      "/icons/custom-brand.png",
      "https://app.matrix-os.com/icons/custom-brand.png",
      200,
    );
    expect(unversioned.get("cache-control")).toBe("private, max-age=86400");
    expect(unversioned.get("vary")).toBe("Cookie, Accept-Encoding");
  });

  it("keeps the immutable chunk policy on a 304 revalidation but never on a failure", () => {
    const chunk = "/_next/static/chunks/app/page-cdf816dfe3eaf563.js";
    const revalidated = new Headers();
    applyAppDomainRuntimeAssetCacheHeaders(revalidated, chunk, `https://app.matrix-os.com${chunk}`, 304);
    expect(revalidated.get("cache-control")).toBe("private, max-age=31536000, immutable");

    const missing = new Headers({ "cache-control": "public, max-age=31536000, immutable" });
    applyAppDomainRuntimeAssetCacheHeaders(missing, chunk, `https://app.matrix-os.com${chunk}`, 404);
    expect(missing.get("cache-control")).toBe("private, no-store");
  });

  it("still varies other runtime assets on the session cookie", () => {
    const headers = new Headers();
    applyAppDomainRuntimeAssetCacheHeaders(
      headers,
      "/wallpapers/dusk.webp",
      "https://app.matrix-os.com/wallpapers/dusk.webp",
      200,
    );
    expect(headers.get("cache-control")).toBe("private, max-age=86400");
    expect(headers.get("vary")).toBe("Cookie, Accept-Encoding");
  });
});

describe("ClerkAuth.verify (session routing)", () => {
  let auth: ClerkAuth;

  it("returns authenticated with userId on valid token", async () => {
    auth = createClerkAuth({
      verifyToken: vi.fn().mockResolvedValue({ sub: "user_abc123" }),
    });
    const result = await auth.verify("tok_valid");
    expect(result.authenticated).toBe(true);
    expect(result.userId).toBe("user_abc123");
  });

  it("returns not authenticated on invalid token", async () => {
    auth = createClerkAuth({
      verifyToken: vi.fn().mockRejectedValue(new Error("expired")),
    });
    const result = await auth.verify("tok_expired");
    expect(result.authenticated).toBe(false);
    expect(result.error).toContain("expired");
  });

  it("returns not authenticated when verifyToken throws non-Error", async () => {
    auth = createClerkAuth({
      verifyToken: vi.fn().mockRejectedValue("string error"),
    });
    const result = await auth.verify("tok_bad");
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe("Token verification failed");
  });
});

describe("Session routing integration (app.matrix-os.com)", () => {
  it("verify extracts userId without matching against expected", async () => {
    const auth = createClerkAuth({
      verifyToken: vi.fn().mockResolvedValue({ sub: "user_xyz" }),
    });

    // verify does NOT check ownership -- just extracts userId
    const result = await auth.verify("tok_session");
    expect(result.authenticated).toBe(true);
    expect(result.userId).toBe("user_xyz");

    // verifyAndMatchOwner would fail with wrong userId
    const matchResult = await auth.verifyAndMatchOwner("tok_session", "user_wrong");
    expect(matchResult.authenticated).toBe(false);
  });
});
