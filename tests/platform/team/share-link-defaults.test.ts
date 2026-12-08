import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

describe("share link defaults (spec 2789 C1)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
  });
  afterEach(async () => { await destroyTestPlatformDb(fixture.db); });

  it("starts at 24 hours and sign-in required, saves at the current revision, and refuses a stale write", async () => {
    const { routes } = await createTeamOrg({ env: { MATRIX_FLAGS: "all" }, db, resolveActor: async () => "user_owner0000000000000000" });
    const call = (method: string, body?: unknown) => routes.request("/api/share-links/defaults", {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    expect(await (await call("GET")).json()).toEqual({ expiry: "24h", requireSignIn: true, revision: 0 });
    expect(await (await call("PUT", { expiry: "7d", requireSignIn: false, revision: 0 })).json()).toEqual({ expiry: "7d", requireSignIn: false, revision: 1 });
    expect((await call("PUT", { expiry: "1h", requireSignIn: true, revision: 0 })).status).toBe(409);
    expect((await call("PUT", { expiry: "1h", requireSignIn: true, revision: 1 })).status).toBe(200);
    expect((await call("PUT", { expiry: "1y", requireSignIn: true, revision: 2 })).status).toBe(422);
  });
});
