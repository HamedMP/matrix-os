import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrowserPreferencesSchema, BrowserSettingsResponseSchema } from "@matrix-os/contracts/browser-runs";
import { BrowserSettingsStore } from "../../packages/gateway/src/browser-runs/settings-store.js";
import { BrowserRunsError, BrowserRunsStore } from "../../packages/gateway/src/browser-runs/store.js";

/**
 * Settings › Browser (84.16 tabs; Figma 20.7 content): the owner's browser preferences in owner Postgres, and
 * this computer's Agents profile read-only. One row; a stale revision never overwrites a newer choice.
 */
let kysely: Kysely<any>;
let settings: BrowserSettingsStore;

beforeEach(async () => {
  kysely = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
  const runs = new BrowserRunsStore(kysely);
  await runs.bootstrap();
  settings = new BrowserSettingsStore(kysely, { computerId: "computer:primary", computerName: "Main computer" });
  await settings.bootstrap();
}, 30_000);

afterEach(async () => { await kysely.destroy(); });

describe("BrowserSettingsStore", () => {
  it("answers defaults before the owner has chosen anything", async () => {
    const value = BrowserSettingsResponseSchema.parse(await settings.get());
    expect(value.preferences).toEqual({
      defaultRoute: "project", onRouteLost: "ask", allowStreamed: true, agentsCanDrive: true, saveDownloadsTo: "routing", revision: 0,
    });
  });

  it("saves a change and bumps the revision; the next change must name it", async () => {
    const first = await settings.set({ baseRevision: 0, defaultRoute: "this_mac" });
    expect(BrowserPreferencesSchema.parse(first)).toMatchObject({ defaultRoute: "this_mac", onRouteLost: "ask", revision: 1 });
    const second = await settings.set({ baseRevision: 1, saveDownloadsTo: "this_mac", allowStreamed: false });
    expect(second).toMatchObject({ defaultRoute: "this_mac", saveDownloadsTo: "this_mac", allowStreamed: false, revision: 2 });
    expect((await settings.get()).preferences).toEqual(second);
  });

  it("refuses a stale revision as a conflict and keeps the newer choice", async () => {
    await settings.set({ baseRevision: 0, defaultRoute: "ask" });
    await expect(settings.set({ baseRevision: 0, defaultRoute: "this_mac" })).rejects.toMatchObject({ code: "conflict" });
    await expect(settings.set({ baseRevision: 7, defaultRoute: "this_mac" })).rejects.toBeInstanceOf(BrowserRunsError);
    expect((await settings.get()).preferences.defaultRoute).toBe("ask");
  });

  it("lists this computer's Agents profile with its sign-in count from agent access", async () => {
    expect((await settings.get()).profiles).toEqual([
      { computerId: "computer:primary", computerName: "Main computer", kind: "cloud", profile: "Agents", signIns: 0 },
    ]);
    await kysely.insertInto("browser_agent_access").values({
      computer_id: "computer:primary", computer_name: "Main computer", state: "allowed", signed_in_sites: JSON.stringify(["example.com", "example.org"]),
    }).execute();
    expect((await settings.get()).profiles[0]).toMatchObject({ signIns: 2 });
  });
});
