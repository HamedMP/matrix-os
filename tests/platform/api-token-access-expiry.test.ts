import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import { API_ACCESS_TTL_SEC, API_VERIFIER_CLOCK_TOLERANCE_SEC, type ApiToken } from "@matrix-os/contracts/public-api";
import { issueApiAccessJwt } from "../../packages/platform/src/api-tokens/exchange.js";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000;
const token = (expiresInSec: number): ApiToken => ({
  id: "tok_aaaaaaaaaaaaaaaaaaaa", name: "agent", bundle: "read_only", audience: "user", scopes: ["system.read"], computers: null, last4: "abcd",
  createdAt: new Date((NOW - 3600) * 1000).toISOString(), expiresAt: new Date((NOW + expiresInSec) * 1000).toISOString(), lastUsedAt: null, revokedAt: null,
});

// Codex P0: an exchange just before the parent token expires produced a JWT that outlived it.
describe("access JWT lifetime", () => {
  it("is 5 minutes when the parent token lives longer", async () => {
    const issued = await issueApiAccessJwt({ secret: SECRET, owner: "user_a", token: token(86_400), now: NOW });
    expect(decodeJwt(issued!.accessToken).exp).toBe(NOW + API_ACCESS_TTL_SEC);
  });

  it("ends before the parent token, allowing for the verifier's clock tolerance", async () => {
    const issued = await issueApiAccessJwt({ secret: SECRET, owner: "user_a", token: token(120), now: NOW });
    const exp = decodeJwt(issued!.accessToken).exp!;
    expect(exp + API_VERIFIER_CLOCK_TOLERANCE_SEC).toBeLessThanOrEqual(NOW + 120);
    expect(issued!.expiresAt).toBe(exp * 1000);
  });

  it("is not issued when the parent token ends within the tolerance", async () => {
    expect(await issueApiAccessJwt({ secret: SECRET, owner: "user_a", token: token(API_VERIFIER_CLOCK_TOLERANCE_SEC), now: NOW })).toBeNull();
    expect(await issueApiAccessJwt({ secret: SECRET, owner: "user_a", token: token(-5), now: NOW })).toBeNull();
  });
});
