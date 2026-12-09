import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS } from "@matrix-os/contracts/public-api";
import { registerBrowserRunOperations } from "../../packages/gateway/src/browser-runs/operations.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers.js";

const principal = { userId: "default", source: "session" } as never;
const owner = { identity: "matrix-owner", binding: "owner" };
const app = { identity: "some-app", binding: "app:abc" };

let kysely: Kysely<any>;
let registration: ReturnType<typeof registerBrowserRunOperations>;
let flagOn = true;
const lookup = createOperationHandlerLookup({ isEnabled: async (flag) => flag === "browser_agent_runs" && flagOn });

beforeEach(async () => {
  clearOperationHandlers();
  flagOn = true;
  const pglite = await KyselyPGlite.create();
  kysely = new Kysely<any>({ dialect: pglite.dialect });
  registration = registerBrowserRunOperations({ kysely: () => kysely });
}, 30_000);

afterEach(async () => {
  clearOperationHandlers();
  await registration.close();
  await kysely.destroy();
});

describe("browser.* operations (WS-2 registry)", () => {
  it("serves runs and access to the owner, through the registry's contracts", async () => {
    const store = (await registration.store())!;
    await store.upsertComputer({ computerId: "computer:primary", computerName: "Main computer", windowCap: 2 });
    const run = await (await registration.lifecycle())!.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: { kind: "chat_agent", chatId: "c1", turnId: "t1", harness: "codex" }, actorLabel: "codex", title: "Compare", interactive: true });
    const listed = await lookup("browser.runs.list")!(principal, { chatId: "c1", limit: 50 }, owner);
    expect(listed).toMatchObject({ ok: true, result: { runs: [{ runId: run.runId, state: "first_use" }] } });
    const set = await lookup("browser.agentAccess.set")!(principal, { computerId: "computer:primary", state: "allowed", mode: "risky", baseRevision: 0 }, owner);
    expect(set).toMatchObject({ ok: true, result: { state: "allowed", windowsInUse: 1 } });
    const stale = await lookup("browser.runs.stop")!(principal, { runId: run.runId, baseRevision: 0 }, owner);
    expect(stale).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  // Fault: an app or token takes control of a signed-in browser or answers a risky step.
  it("refuses owner-only operations to apps and keeps them out of every token grant", async () => {
    const reply = await lookup("browser.runs.takeControl")!(principal, { runId: "run_x", baseRevision: 0 }, app);
    expect(reply).toMatchObject({ ok: false, error: { code: "denied" } });
    for (const name of ["browser.runs.takeControl", "browser.runs.handBack", "browser.runs.decide", "browser.agentAccess.set", "browser.agentAccess.setMode", "browser.preapprovals.revoke"] as const) {
      expect(PUBLIC_API_BINDINGS[name].grantableTo).toEqual([]);
      expect(APP_OS_OPERATIONS[name].scope).toBe("browser.control");
    }
  });

  it("answers unavailable while browser_agent_runs is off, and not_found for an unknown run", async () => {
    expect(await lookup("browser.runs.get")!(principal, { runId: "run_missing" }, owner)).toMatchObject({ ok: false, error: { code: "not_found" } });
    flagOn = false;
    expect(await lookup("browser.runs.list")!(principal, { limit: 10 }, owner)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("answers unavailable without an owner database", async () => {
    clearOperationHandlers();
    await registration.close();
    registration = registerBrowserRunOperations({ kysely: () => null });
    expect(await lookup("browser.agentAccess.list")!(principal, {}, owner)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
});
