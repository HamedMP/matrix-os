import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS } from "@matrix-os/contracts/public-api";
import { registerBrowserRunOperations } from "../../packages/gateway/src/browser-runs/operations.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers.js";

/**
 * `browser.settings.get` / `browser.settings.set` (Settings › Browser tabs): reads follow the other browser
 * reads; changing preferences is owner-session only and never token-reachable. Errors are App OS codes.
 */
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
  kysely = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
  registration = registerBrowserRunOperations({ kysely: () => kysely, settingsComputer: { computerId: "computer:primary", computerName: "Main computer" } });
}, 30_000);

afterEach(async () => {
  clearOperationHandlers();
  await registration.close();
  await kysely.destroy();
});

describe("browser.settings.*", () => {
  it("reads defaults and this computer's profile, then saves an owner change", async () => {
    const got = await lookup("browser.settings.get")!(principal, {}, owner);
    expect(got).toMatchObject({ ok: true, result: { preferences: { defaultRoute: "project", revision: 0 }, profiles: [{ computerId: "computer:primary", profile: "Agents" }] } });
    const set = await lookup("browser.settings.set")!(principal, { baseRevision: 0, defaultRoute: "ask" }, owner);
    expect(set).toMatchObject({ ok: true, result: { defaultRoute: "ask", revision: 1 } });
    expect(await lookup("browser.settings.set")!(principal, { baseRevision: 0, defaultRoute: "this_mac" }, owner)).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  // Fault: an app or token changes where the owner's browser routes or saves downloads.
  it("refuses changes from apps and keeps set out of every grant", async () => {
    expect(await lookup("browser.settings.set")!(principal, { baseRevision: 0, defaultRoute: "ask" }, app)).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(PUBLIC_API_BINDINGS["browser.settings.set"].grantableTo).toEqual([]);
    expect(APP_OS_OPERATIONS["browser.settings.set"].scope).toBe("browser.control");
    expect(APP_OS_OPERATIONS["browser.settings.get"].scope).toBe("browser.read");
  });

  it("is unavailable while browser_agent_runs is off", async () => {
    flagOn = false;
    expect(await lookup("browser.settings.get")!(principal, {}, owner)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
});
