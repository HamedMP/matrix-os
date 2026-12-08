import type { Context } from "hono";
import { appOsFailure, requiredAppOsScope, type AppOsFailure } from "@matrix-os/contracts/app-os";
import type { ApiAccessClaims } from "@matrix-os/contracts/public-api";
import type { AppOsAuthorize } from "../app-os/stream.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { PublicApiDeps } from "./routes.js";
import { logAuditWriteFailure, type TokenCallAuditor } from "./token-call-audit.js";
import { API_TOKEN_CLAIMS_CONTEXT_KEY, isApiTokenRevoked } from "./token-auth.js";

type TerminalCaller = {
  ok: true;
  principal: RequestPrincipal;
  tokenId?: string;
  expiresAt?: number;
  attach(): {
    authorize: AppOsAuthorize;
    finish(result: "ok" | "error"): void;
  };
};

export function createPublicTerminalAdmission(
  deps: Pick<PublicApiDeps, "resolveOwner" | "ownerIds" | "gate">,
  auditTokenCall: TokenCallAuditor,
) {
  // One App OS mount per gateway. Release its listener when the socket closes.
  let onRevoke: ((ids: readonly string[]) => void) | undefined;

  function resolve(context: Context): TerminalCaller | { ok: false; status: 401 | 403 | 500 } {
    const claims = context.get(API_TOKEN_CLAIMS_CONTEXT_KEY as never) as ApiAccessClaims | undefined;
    let principal: RequestPrincipal;
    const expiresAt = claims ? (claims.exp ?? 0) * 1_000 : Infinity;
    const live = () => !claims || (Date.now() < expiresAt && !isApiTokenRevoked(claims.tid));
    if (claims) {
      if (!deps.ownerIds?.includes(claims.sub) || !live()) {
        return { ok: false, status: 401 };
      }
      principal = { userId: claims.sub, source: "api-token" };
    } else {
      const owner = deps.resolveOwner(context);
      if (!owner.ok) return owner;
      principal = owner.principal;
    }
    const identity = claims?.tid ?? "public-owner";

    return {
      ok: true, principal, ...(claims ? { tokenId: claims.tid, expiresAt } : {}),
      attach() {
        let pending: Promise<{ failure: AppOsFailure } | { settle(result: "ok" | "error"): Promise<void> }> | undefined;
        let finished = false;
        return {
          async authorize(_app, operation, input) {
            if (operation !== "terminal.tab.attach" || !live()) return appOsFailure("denied");
            if (!await deps.gate.isEnabled("studio_v2_api")) return appOsFailure("unavailable");
            const scope = requiredAppOsScope(operation, input);
            if (claims) {
              pending ??= (async () => {
                const audit = await auditTokenCall({ kind: "token", principal, claims }, operation, input, scope);
                if (!audit.ok) return { failure: audit };
                const id = await audit.log.record(audit.entry, "pending");
                return { settle: (result) => audit.log.settle(id, result, result === "ok" ? null : "unavailable") };
              })();
              const result = await pending;
              if ("failure" in result) return result.failure;
              if (!live()) return appOsFailure("denied");
            }
            return { ok: true, app: { identity }, scope };
          },
          finish(result) {
            if (finished || !pending) return;
            finished = true;
            void pending.then((entry) => "settle" in entry ? entry.settle(result) : undefined).catch(logAuditWriteFailure);
          },
        };
      },
    };
  }

  return {
    resolve,
    onRevoked(handler: (ids: readonly string[]) => void) {
      onRevoke = handler;
      return () => { if (onRevoke === handler) onRevoke = undefined; };
    },
    closeTokenStreams(ids: readonly string[]) { onRevoke?.(ids); },
  };
}

export type PublicTerminalAdmission = ReturnType<typeof createPublicTerminalAdmission>;
