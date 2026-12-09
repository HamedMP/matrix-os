import { appOsScopeSatisfied, type AppOsScope } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, isTokenGrantableScope, type ApiAccessClaims } from "@matrix-os/contracts/public-api";
import { isApiTokenRevoked } from "./token-auth.js";

export type TokenCallDecision = { allowed: true } | { allowed: false; reason: "not_bound" | "human_only" | "scope" | "computer" | "revoked" };

/**
 * The one admission rule for a token call (spec 2773 K3; modelled in
 * specs/2773-views-and-themes/models/scopes.als): the operation is bound to
 * tokens, its scope is never an approve scope and is held by the token, the
 * token covers this computer, and it is not revoked.
 */
export function decideTokenCall(input: {
  claims: ApiAccessClaims;
  operation: string;
  scope: AppOsScope;
  runtimeSlot: string;
  isRevoked?: (tokenId: string) => boolean;
}): TokenCallDecision {
  const { claims } = input;
  if ((input.isRevoked ?? isApiTokenRevoked)(claims.tid)) return { allowed: false, reason: "revoked" };
  const binding = (PUBLIC_API_BINDINGS as Record<string, { grantableTo: readonly string[] } | undefined>)[input.operation];
  if (binding?.grantableTo.includes("token") !== true) return { allowed: false, reason: "not_bound" };
  if (!isTokenGrantableScope(input.scope)) return { allowed: false, reason: "human_only" };
  if (!appOsScopeSatisfied(claims.scp as AppOsScope[], input.scope)) return { allowed: false, reason: "scope" };
  if (claims.cmp !== null && !claims.cmp.includes(input.runtimeSlot)) return { allowed: false, reason: "computer" };
  return { allowed: true };
}
