import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOKEN_SCOPE_BUNDLES, type ApiAccessClaims } from "@matrix-os/contracts/public-api";
import { decideTokenCall } from "../../packages/gateway/src/public-api/token-admission";
import { requiredAppOsScope } from "@matrix-os/contracts/app-os";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers";
import { registerViewOperations } from "../../packages/gateway/src/views/operations";

let kysely: Kysely<any>;
const principal = { userId: "default", source: "session" } as never;
beforeEach(async () => {
  clearOperationHandlers();
  const pglite = await KyselyPGlite.create();
  kysely = new Kysely<any>({ dialect: pglite.dialect });
  registerViewOperations({ kysely: () => kysely });
});
afterEach(async () => { clearOperationHandlers(); await kysely.destroy(); });

const lookup = createOperationHandlerLookup({ isEnabled: async () => true });
const app = (identity: string) => ({ identity, binding: "12:34" });
const owner = { identity: "matrix-owner", binding: "owner" };

describe("views.state binding (Codex P0)", () => {
  // Fault: an app with views.state read or replaced another view's state.
  it("lets an app reach only its own view slots", async () => {
    const patch = lookup("views.state.patch")!;
    const get = lookup("views.state.get")!;
    expect(await patch(principal, { view: "view:agents-first.main", baseRevision: 0, document: { a: 1 } }, app("agents-first"))).toMatchObject({ ok: true });
    expect(await get(principal, { view: "view:agents-first.main" }, app("agents-first"))).toMatchObject({ ok: true, result: { document: { a: 1 } } });
    for (const view of ["view:other.main", "studio", "view:agents-firstx.main"]) {
      expect(await get(principal, { view }, app("agents-first")), view).toMatchObject({ ok: false, error: { code: "denied" } });
      expect(await patch(principal, { view, baseRevision: 0, document: {} }, app("agents-first")), view).toMatchObject({ ok: false, error: { code: "denied" } });
    }
  });

  it("lets the owner (sessions, tokens) reach any slot", async () => {
    expect(await lookup("views.state.patch")!(principal, { view: "studio", baseRevision: 0, document: { pane: "left" } }, owner)).toMatchObject({ ok: true });
    expect(await lookup("views.state.get")!(principal, { view: "view:other.main" })).toMatchObject({ ok: true });
  });

  // Fault: a Read-only token could change view settings.
  it("keeps view writes out of the Read-only bundle", () => {
    expect(requiredAppOsScope("views.state.patch", {})).toBe("views.state.write");
    const claims = { tid: "tok_aaaaaaaaaaaaaaaaaaaa", tname: "agent", sub: "default", cmp: null, scp: [...TOKEN_SCOPE_BUNDLES.read_only.scopes] } as unknown as ApiAccessClaims;
    expect(decideTokenCall({ claims, operation: "views.state.patch", scope: "views.state.write", runtimeSlot: "primary" }).allowed).toBe(false);
    expect(decideTokenCall({ claims, operation: "views.state.get", scope: "views.state", runtimeSlot: "primary" }).allowed).toBe(true);
  });
});
