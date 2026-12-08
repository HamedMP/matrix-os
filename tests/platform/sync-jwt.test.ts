import { createHmac } from "node:crypto";
import { describe, it, expect } from "vitest";
import { generateKeyPair } from "jose";
import {
  SYNC_JWT_AUDIENCE,
  issueSyncJwt,
  verifySyncJwt,
  SYNC_JWT_ISSUER,
} from "../../packages/platform/src/sync-jwt.js";

function base64UrlEncode(value: string | Uint8Array): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function signHs256Jwt(
  claims: Record<string, unknown>,
  secretBytes: Uint8Array,
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", Buffer.from(secretBytes))
    .update(signingInput)
    .digest();
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

const SECRET = "test-secret-at-least-32-characters-long";

describe("signed verified human-device provenance", () => {
  const input = {
    secret: SECRET, clerkUserId: "user_owner", handle: "alice",
    gatewayUrl: "https://alice.matrix-os.com",
  };

  it("refuses to issue device provenance on a verified browser session", async () => {
    await expect(issueSyncJwt({
      ...input, sessionProvenance: "clerk-browser", verifiedHumanBrowser: true,
      client: "matrix-os-desktop", verified_human_device: true,
    })).rejects.toThrow("Invalid sync JWT claims");
  });

  it.each([
    { name: "unknown client", client: "matrixos-cli", marker: true, expOffset: 120 },
    { name: "missing client", client: undefined, marker: true, expOffset: 120 },
    { name: "string marker", client: "matrix-os-desktop", marker: "true", expOffset: 120 },
    { name: "fractional expiry", client: "matrix-os-desktop", marker: true, expOffset: 120.5 },
  ])("ignores device proof with $name on a signed JWT", async ({ client, marker, expOffset }) => {
    const now = 1_700_000_000;
    const issued = await issueSyncJwt({ ...input, sessionProvenance: "clerk-device", now });
    const token = signHs256Jwt({
      ...issued.claims, client, verified_human_device: marker, exp: now + expOffset,
    }, new TextEncoder().encode(SECRET));
    const claims = await verifySyncJwt(token, { secret: SECRET, now });
    expect(claims.client).toBe(client === "matrix-os-desktop" ? client : undefined);
    expect(claims.verified_human_device).toBeUndefined();
  });
});

describe("signed verified human-browser provenance", () => {
  const input = { secret: SECRET, clerkUserId: "user_owner", handle: "owner-pc", gatewayUrl: "https://app.example.test/vm/owner-pc" };
  it("adds the stronger marker only on an explicit server-issued browser session", async () => {
    const strong = await issueSyncJwt({ ...input, sessionProvenance: "clerk-browser", verifiedHumanBrowser: true });
    expect((await verifySyncJwt(strong.token, { secret: SECRET })).verified_human_browser).toBe(true);
    for (const sessionProvenance of [undefined, "clerk-browser", "clerk-device"] as const) {
      const legacy = await issueSyncJwt({ ...input, sessionProvenance });
      expect(Object.hasOwn(await verifySyncJwt(legacy.token, { secret: SECRET }), "verified_human_browser")).toBe(false);
    }
  });
  it.each([undefined, "clerk-device"] as const)("does not issue a human-browser marker for %s provenance", async sessionProvenance => {
    await expect(issueSyncJwt({ ...input, sessionProvenance, verifiedHumanBrowser: true })).rejects.toThrow("Invalid sync JWT claims");
  });
  it.each([false, "true", 1, {}, [true]])("strictly rejects malformed signed human marker %j", async marker => {
    const token = signHs256Jwt({ sub: "user_owner", handle: "owner-pc", gateway_url: input.gatewayUrl,
      aud: SYNC_JWT_AUDIENCE, iss: SYNC_JWT_ISSUER, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 120,
      session_provenance: "clerk-browser", verified_human_browser: marker }, new TextEncoder().encode(SECRET));
    await expect(verifySyncJwt(token, { secret: SECRET })).rejects.toThrow("Invalid sync JWT claims");
  });
  it("rejects a correctly signed marker attached to device provenance", async () => {
    const token = signHs256Jwt({ sub: "user_owner", handle: "owner-pc", gateway_url: input.gatewayUrl,
      aud: SYNC_JWT_AUDIENCE, iss: SYNC_JWT_ISSUER, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 120,
      session_provenance: "clerk-device", verified_human_browser: true }, new TextEncoder().encode(SECRET));
    await expect(verifySyncJwt(token, { secret: SECRET })).rejects.toThrow("Invalid sync JWT claims");
  });
  it("does not accept a strong marker with a fractional signed session expiry", async () => {
    const token = signHs256Jwt({ sub: "user_owner", handle: "owner-pc", gateway_url: input.gatewayUrl,
      aud: SYNC_JWT_AUDIENCE, iss: SYNC_JWT_ISSUER, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 120.5,
      session_provenance: "clerk-browser", verified_human_browser: true }, new TextEncoder().encode(SECRET));
    await expect(verifySyncJwt(token, { secret: SECRET })).rejects.toThrow("Invalid sync JWT claims");
  });
});

describe("sync-jwt: issuance", () => {
  it("issues a JWT with the expected claims", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
      now: 1_700_000_000,
    });

    expect(issued.token.split(".")).toHaveLength(3);
    expect(issued.claims).toMatchObject({
      sub: "user_abc",
      handle: "alice",
      gateway_url: "https://alice.matrix-os.com",
      aud: SYNC_JWT_AUDIENCE,
      iss: SYNC_JWT_ISSUER,
      iat: 1_700_000_000,
    });
    expect(issued.claims.exp).toBeGreaterThan(issued.claims.iat);
  });

  it("defaults expiresInSec to 24 hours", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
      now: 1_700_000_000,
    });

    const oneDay = 24 * 60 * 60;
    expect(issued.claims.exp - issued.claims.iat).toBe(oneDay);
    expect(issued.expiresAt).toBe((1_700_000_000 + oneDay) * 1000);
  });

  it("can carry the selected runtime slot for same-handle VPS sessions", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://code.matrix-os.com",
      runtimeSlot: "staging",
      now: 1_700_000_000,
    });

    expect(issued.claims.runtime_slot).toBe("staging");
    await expect(verifySyncJwt(issued.token, { secret: SECRET, now: 1_700_000_000 })).resolves.toMatchObject({
      runtime_slot: "staging",
    });
  });
});

describe("sync-jwt: verified interactive session provenance", () => {
  it.each(['clerk-device', 'clerk-browser'] as const)('roundtrips signed %s provenance', async sessionProvenance => {
    const issued = await issueSyncJwt({ secret: SECRET, clerkUserId: 'user_abc', handle: 'alice',
      gatewayUrl: 'https://alice.matrix-os.com', sessionProvenance });
    expect((await verifySyncJwt(issued.token, { secret: SECRET })).session_provenance).toBe(sessionProvenance);
  });
  it.each(['machine', '', 42])('rejects invalid signed provenance %s', async session_provenance => {
    const now = Math.floor(Date.now() / 1000);
    const token = signHs256Jwt({ sub: 'user_abc', handle: 'alice', gateway_url: 'https://alice.matrix-os.com',
      aud: SYNC_JWT_AUDIENCE, iss: SYNC_JWT_ISSUER, iat: now, exp: now + 60, session_provenance }, new TextEncoder().encode(SECRET));
    await expect(verifySyncJwt(token, { secret: SECRET })).rejects.toThrow('Invalid sync JWT claims');
  });
  it('keeps legacy authentication unmarked and rejects tampered provenance', async () => {
    const issued = await issueSyncJwt({ secret: SECRET, clerkUserId: 'user_abc', handle: 'alice', gatewayUrl: 'https://alice.matrix-os.com' });
    expect((await verifySyncJwt(issued.token, { secret: SECRET })).session_provenance).toBeUndefined();
    const parts = issued.token.split('.');
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString());
    payload.session_provenance = 'clerk-device';
    parts[1] = Buffer.from(JSON.stringify(payload)).toString('base64url');
    await expect(verifySyncJwt(parts.join('.'), { secret: SECRET })).rejects.toThrow();
  });
});

describe("sync-jwt: verification", () => {
  it("verifies a valid token issued with the same secret", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
    });

    const claims = await verifySyncJwt(issued.token, { secret: SECRET });
    expect(claims.sub).toBe("user_abc");
    expect(claims.handle).toBe("alice");
  });

  it("rejects a token signed with a different secret", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
    });

    await expect(
      verifySyncJwt(issued.token, { secret: "different-secret-also-32-chars-long!!" }),
    ).rejects.toThrow();
  });

  it("rejects HS256 tokens when verifying with a configured public key", async () => {
    const { publicKey } = await generateKeyPair("RS256");
    const token = signHs256Jwt({
      sub: "user_abc",
      handle: "alice",
      gateway_url: "https://alice.matrix-os.com",
      aud: SYNC_JWT_AUDIENCE,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      iss: SYNC_JWT_ISSUER,
    }, new TextEncoder().encode("fake-public-key-material"));

    await expect(
      verifySyncJwt(token, { publicKey }),
    ).rejects.toThrow();
  });

  it("rejects an expired token", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
      now: 1_000,
      expiresInSec: 60,
    });

    await expect(
      verifySyncJwt(issued.token, { secret: SECRET, now: 2_000 }),
    ).rejects.toThrow();
  });

  it("rejects a token whose handle does not match expectedHandle", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
    });

    await expect(
      verifySyncJwt(issued.token, {
        secret: SECRET,
        expectedHandle: "bob",
      }),
    ).rejects.toThrow();
  });

  it("accepts a token whose handle matches expectedHandle", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
    });

    const claims = await verifySyncJwt(issued.token, {
      secret: SECRET,
      expectedHandle: "alice",
    });
    expect(claims.handle).toBe("alice");
  });

  it("accepts a token within the default 30-second clock tolerance", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
      now: 1_000,
      expiresInSec: 60,
    });

    const claims = await verifySyncJwt(issued.token, {
      secret: SECRET,
      now: 1_075,
    });
    expect(claims.sub).toBe("user_abc");
  });

  it("rejects a token with an empty sub claim", async () => {
    const token = signHs256Jwt({
      sub: "",
      handle: "alice",
      gateway_url: "https://alice.matrix-os.com",
      aud: SYNC_JWT_AUDIENCE,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      iss: SYNC_JWT_ISSUER,
    }, new TextEncoder().encode(SECRET));

    await expect(
      verifySyncJwt(token, { secret: SECRET }),
    ).rejects.toThrow(/Invalid sync JWT claims/);
  });

  it("rejects a token with a tampered payload", async () => {
    const issued = await issueSyncJwt({
      secret: SECRET,
      clerkUserId: "user_abc",
      handle: "alice",
      gatewayUrl: "https://alice.matrix-os.com",
    });

    const [header, , signature] = issued.token.split(".");
    const evilPayload = Buffer.from(
      JSON.stringify({
        sub: "user_abc",
        handle: "evil",
        gateway_url: "https://evil.example",
        iat: 1,
        exp: 9_999_999_999,
        iss: SYNC_JWT_ISSUER,
      }),
    )
      .toString("base64url");
    const tampered = `${header}.${evilPayload}.${signature}`;

    await expect(
      verifySyncJwt(tampered, { secret: SECRET }),
    ).rejects.toThrow();
  });
});
