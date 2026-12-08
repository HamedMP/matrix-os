import fc from "fast-check";
import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import { APP_OS_SCOPE_NAMES, appOsScopeSatisfied, type AppOsScope } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, TOKEN_SCOPE_BUNDLES, resolveTokenScopes, type ApiToken, type TokenBundle } from "@matrix-os/contracts/public-api";
import { decideTokenCall } from "../../packages/gateway/src/public-api/token-admission";
import { issueApiAccessJwt } from "../../packages/platform/src/api-tokens/exchange";

/**
 * Property tests of the real admission and exchange code against the
 * properties of specs/2773-views-and-themes/models/scopes.als.
 */
const scope = fc.constantFrom(...APP_OS_SCOPE_NAMES, "chats.approve" as AppOsScope);
const slot = fc.constantFrom("primary", "build", "laptop");
const operation = fc.constantFrom(...Object.keys(PUBLIC_API_BINDINGS), "kernel.submit", "made.up");
const claims = fc.record({
  sub: fc.constant("user_x"),
  tid: fc.constant("tok_aaaaaaaaaaaaaaaaaaaa"),
  tname: fc.constant("t"),
  scp: fc.uniqueArray(scope, { maxLength: 10 }),
  cmp: fc.option(fc.uniqueArray(slot, { minLength: 1, maxLength: 3 }), { nil: null }),
});

describe("token admission (model properties on the real code)", () => {
  it("admits only bound operations, held non-approve scopes, on covered computers, for live tokens", () => {
    fc.assert(fc.property(claims, operation, scope, slot, fc.boolean(), (c, op, s, here, revoked) => {
      const decision = decideTokenCall({ claims: c, operation: op, scope: s, runtimeSlot: here, isRevoked: () => revoked });
      if (!decision.allowed) return;
      const binding = (PUBLIC_API_BINDINGS as Record<string, { grantableTo: readonly string[] }>)[op];
      expect(binding?.grantableTo).toContain("token");
      expect(s.endsWith(".approve")).toBe(false);
      expect(appOsScopeSatisfied(c.scp as AppOsScope[], s)).toBe(true);
      expect(c.cmp === null || c.cmp.includes(here)).toBe(true);
      expect(revoked).toBe(false);
    }), { numRuns: 2_000 });
  });

  it("a revoked token admits nothing", () => {
    fc.assert(fc.property(claims, operation, scope, slot, (c, op, s, here) => {
      expect(decideTokenCall({ claims: c, operation: op, scope: s, runtimeSlot: here, isRevoked: () => true }).allowed).toBe(false);
    }));
  });

  it("creating never grants an approve scope or anything outside the bundle or the request", () => {
    const bundle = fc.constantFrom(...(Object.keys(TOKEN_SCOPE_BUNDLES) as TokenBundle[]), "custom" as const);
    fc.assert(fc.property(bundle, fc.uniqueArray(fc.oneof(scope, fc.string({ maxLength: 12 })), { maxLength: 12 }), (b, requested) => {
      const granted = resolveTokenScopes(b, requested);
      const allowedSet = new Set<string>(b === "custom" ? requested : TOKEN_SCOPE_BUNDLES[b].scopes);
      for (const s of granted) {
        expect(s.endsWith(".approve")).toBe(false);
        expect(allowedSet.has(s)).toBe(true);
      }
    }));
  });

  it("exchange and refresh never widen scopes or computers", async () => {
    await fc.assert(fc.asyncProperty(fc.uniqueArray(scope, { maxLength: 8 }), fc.option(fc.uniqueArray(slot, { minLength: 1, maxLength: 3 }), { nil: null }), async (scopes, computers) => {
      const token: ApiToken = {
        id: "tok_aaaaaaaaaaaaaaaaaaaa", name: "t", bundle: "custom", scopes: resolveTokenScopes("custom", scopes), computers,
        audience: "user", last4: "abcd", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1e9).toISOString(), lastUsedAt: null, revokedAt: null,
      };
      for (let refresh = 0; refresh < 2; refresh++) {
        const issued = await issueApiAccessJwt({ secret: "k".repeat(40), owner: "user_x", token });
        const jwt = decodeJwt(issued.accessToken) as { scp: string[]; cmp: string[] | null };
        expect(jwt.scp).toEqual(token.scopes);
        expect(jwt.cmp).toEqual(token.computers);
      }
    }), { numRuns: 50 });
  });
});
