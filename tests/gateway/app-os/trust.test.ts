import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveEligibleApp } from "../../../packages/gateway/src/app-os/trust";
import { createHome, installApp, removeHome } from "./helpers";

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
});
