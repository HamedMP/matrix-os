import { rename } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveEligibleApp } from "../../../packages/gateway/src/app-os/trust";
import { createHome, installApp, removeHome } from "./helpers";

// Runs a step right before or after one real manifest read, where another process could act.
const around = vi.hoisted(() => ({ before: null as (() => Promise<void>) | null, after: null as (() => Promise<void>) | null }));
vi.mock("../../../packages/gateway/src/bounded-json-file", async (original) => {
  const real = await original<typeof import("../../../packages/gateway/src/bounded-json-file")>();
  return { ...real, readBoundedJsonFileWithIdentity: async (path: string, maxBytes: number) => {
    const { before, after } = around;
    around.before = around.after = null;
    await before?.();
    const document = await real.readBoundedJsonFileWithIdentity(path, maxBytes);
    await after?.();
    return document;
  } };
});

let home: string;
beforeEach(async () => { home = await createHome(); });
afterEach(() => removeHome(home));

describe("resolveEligibleApp", () => {
  it("returns the manifest's name and only its App OS scopes", async () => {
    await installApp(home, "term", { name: "My Terminal", permissions: ["files", "terminal.list", "terminal.root", "terminal.control"] });
    expect(await resolveEligibleApp(home, "term")).toEqual({
      identity: "term", name: "My Terminal", declared: ["terminal.list", "terminal.control"], binding: expect.any(String),
    });
  });

  it("cleans a name that could rearrange the text of a prompt, and never returns an empty one", async () => {
    await installApp(home, "term", { name: "Pay\u202eroll\nBot" });
    expect((await resolveEligibleApp(home, "term"))?.name).toBe("Pay roll Bot");
    await installApp(home, "lite", { dir: "tools/lite", name: "\u200b \u202e" });
    expect((await resolveEligibleApp(home, "lite"))?.name).toBe("tools/lite");
  });

  it("resolves the directory path and the slug to one identity", async () => {
    await installApp(home, "lite", { dir: "tools/terminal-lite" });
    const byPath = await resolveEligibleApp(home, "tools/terminal-lite");
    expect(byPath?.identity).toBe("tools/terminal-lite");
    expect(await resolveEligibleApp(home, "lite")).toEqual(byPath);
  });

  it("uses the slug when the directory name is not a valid identity", async () => {
    await installApp(home, "lite", { dir: "Terminal Lite" });
    expect((await resolveEligibleApp(home, "lite"))?.identity).toBe("lite");
  });

  it.each([
    ["installed from the gallery", { installed_from: { slug: "term", installedAt: "2026-12-01T00:00:00.000Z" } }],
    ["forked", { forked_from: { author: "@friend", slug: "term", version: "1.0.0" } }],
    ["hidden", { hidden: true }],
    ["shared", { scope: "shared" }],
    ["community", { listingTrust: "community" }],
    ["without listing trust", { listingTrust: undefined }],
  ])("refuses an app that is %s, on the next call after the change", async (_case, manifest) => {
    await installApp(home, "term");
    expect(await resolveEligibleApp(home, "term")).not.toBeNull();
    await installApp(home, "term", { manifest });
    expect(await resolveEligibleApp(home, "term")).toBeNull();
  });

  it("refuses unknown and ambiguous apps", async () => {
    expect(await resolveEligibleApp(home, "term")).toBeNull();
    await installApp(home, "term");
    await installApp(home, "term", { dir: "copy" });
    expect(await resolveEligibleApp(home, "term")).toBeNull();
  });

  it.each(["before", "after"] as const)("refuses an app whose directory is replaced right %s its manifest is read", async (moment) => {
    const dir = await installApp(home, "term", { permissions: ["terminal.control"] });
    const next = await installApp(home, "term", { dir: "../next", permissions: ["terminal.list"] });
    const original = await resolveEligibleApp(home, "term");
    around[moment] = async () => { await rename(dir, join(home, "old")); await rename(next, dir); };
    // Never one app's manifest with the other's binding.
    expect(await resolveEligibleApp(home, "term")).toBeNull();
    const replacement = await resolveEligibleApp(home, "term");
    expect(replacement).toMatchObject({ declared: ["terminal.list"] });
    expect(replacement?.binding).not.toBe(original?.binding);
  });
});
