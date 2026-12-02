import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { TrieRouter } from "hono/router/trie-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_ERROR_MESSAGES, AppOsGrantListSchema, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { authMiddleware } from "../../../packages/gateway/src/auth";
import { registerAppOs } from "../../../packages/gateway/src/server/app-os-routes";
import { createGateway, OWNER, platformHeaders, stubManagedEnv, TOKEN } from "./gateway";
import { bindingOf, createHome, installApp, installationOf, removeHome } from "./helpers";

let home: string;
beforeEach(async () => { stubManagedEnv(); home = await createHome(); });
afterEach(async () => { vi.unstubAllEnvs(); await removeHome(home); });

async function reply(response: Response | Promise<Response>): Promise<AppOsCallReply> {
  const settled = await response;
  expect(settled.status).toBe(200);
  expect(settled.headers.get("cache-control")).toBe("no-store");
  return await settled.json() as AppOsCallReply;
}
const failure = (code: keyof typeof APP_OS_ERROR_MESSAGES, scope?: string) =>
  ({ ok: false, error: { code, message: APP_OS_ERROR_MESSAGES[code], ...(scope ? { scope } : {}) } });
const grantsFile = () => readFile(join(home, "system/app-os-grants.json"), "utf8");

describe("/api/app-grants", () => {
  type Gateway = ReturnType<typeof createGateway>;
  const post = (gateway: Gateway, body: unknown) => reply(gateway.send("POST", "/api/app-grants", body));
  const grant = (gateway: Gateway, app: string, scope: string, identity?: string) => reply(gateway.grant(app, scope, identity));
  async function list(gateway: ReturnType<typeof createGateway>) {
    const answer = await reply(gateway.send("GET", "/api/app-grants"));
    if (!answer.ok) throw new Error(answer.error.code);
    return AppOsGrantListSchema.parse(answer.result).apps;
  }

  it("refuses an ineligible app, an undeclared scope, an ordinary scope and a bad body, and stores nothing", async () => {
    await installApp(home, "term", { permissions: ["terminal.list", "terminal.observe"] });
    await installApp(home, "copied", { permissions: ["terminal.control"], manifest: { forked_from: { slug: "x" } } });
    const gateway = createGateway(home);
    expect(await post(gateway, { app: "missing", scope: "terminal.control", installation: "0".repeat(64) })).toEqual(failure("denied"));
    expect(await grant(gateway, "copied", "terminal.control")).toEqual(failure("denied"));
    expect(await grant(gateway, "term", "terminal.control")).toEqual(failure("undeclared", "terminal.control"));
    expect(await grant(gateway, "term", "apps.write")).toEqual(failure("undeclared", "apps.write"));
    expect(await grant(gateway, "term", "terminal.list")).toEqual(failure("invalid_request"));
    expect(await grant(gateway, "term", "root")).toEqual(failure("invalid_request"));
    expect(await post(gateway, { app: "term", scope: "terminal.observe", installation: await installationOf(home, "term"), name: "x" })).toEqual(failure("invalid_request"));
    await expect(grantsFile()).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("lists approved apps by manifest name and leaves out apps that are gone", async () => {
    const gateway = createGateway(home);
    await installApp(home, "lite", { dir: "tools/lite", name: "Terminal Lite", permissions: ["terminal.control"] });
    const gone = await installApp(home, "gone", { permissions: ["terminal.control"] });
    await installApp(home, "none", { permissions: ["terminal.control"] });
    expect(await grant(gateway, "lite", "terminal.control", "tools/lite")).toEqual({ ok: true, result: null });
    expect(await grant(gateway, "gone", "terminal.control")).toEqual({ ok: true, result: null });
    expect((await list(gateway)).map((entry) => entry.app).sort()).toEqual(["gone", "tools/lite"]);
    await rm(gone, { recursive: true });
    expect(await list(gateway)).toEqual([{ app: "tools/lite", name: "Terminal Lite", scopes: ["terminal.control"] }]);
    // A new app under the old name holds nothing, so there is nothing to show.
    await installApp(home, "gone", { permissions: ["terminal.control"] });
    expect(await list(gateway)).toHaveLength(1);
    // An approval stays visible and revocable while its app is not eligible.
    await installApp(home, "lite", { dir: "tools/lite", name: "Terminal Lite", manifest: { hidden: true } });
    expect(await list(gateway)).toHaveLength(1);
  });

  it("lists and revokes the stored installation when its name is also another app's slug", async () => {
    const gateway = createGateway(home);
    await installApp(home, "termx", { dir: "term", name: "Mine", permissions: ["terminal.control"] });
    await grant(gateway, "termx", "terminal.control", "term");
    await installApp(home, "term", { dir: "other", name: "Other", permissions: ["terminal.control"] });
    await grant(gateway, "other", "terminal.control");
    const other = { app: "other", name: "Other", scopes: ["terminal.control"] };
    expect(await list(gateway)).toEqual([{ app: "term", name: "Mine", scopes: ["terminal.control"] }, other]);
    expect(await reply(gateway.send("DELETE", "/api/app-grants/term/terminal.control"))).toEqual({ ok: true, result: null });
    expect(await list(gateway)).toEqual([other]);
    // A broken manifest has no name to show, and hides nothing either.
    await writeFile(join(home, "apps/other/matrix.json"), "{ half written");
    expect(await list(gateway)).toEqual([{ ...other, name: "other" }]);
  });

  it("revokes only the stored name when a second app holds it as its slug", async () => {
    const gateway = createGateway(home);
    const dir = await installApp(home, "term", { permissions: ["terminal.control"] });
    await grant(gateway, "term", "terminal.control");
    await rename(dir, join(home, "old"));
    await installApp(home, "term", { dir: "other", permissions: ["terminal.control"] });
    await grant(gateway, "other", "terminal.control");
    expect(await reply(gateway.send("DELETE", "/api/app-grants/term/terminal.control"))).toEqual({ ok: true, result: null });
    expect(await list(gateway)).toMatchObject([{ app: "other" }]);
    expect(JSON.parse(await grantsFile()).apps).toHaveLength(1);
  });

  it("revokes by slug, by nested identity, encoded or not, and after the app is gone", async () => {
    const gateway = createGateway(home);
    const dir = await installApp(home, "lite", { dir: "tools/lite", permissions: ["terminal.control"] });
    for (const path of ["lite", "tools%2Flite", "tools/lite"]) {
      await grant(gateway, "lite", "terminal.control", "tools/lite");
      expect(await grantsFile()).toContain("terminal.control");
      expect(await reply(gateway.send("DELETE", `/api/app-grants/${path}/terminal.control`))).toEqual({ ok: true, result: null });
      expect(await grantsFile()).not.toContain("terminal.control");
    }
    await grant(gateway, "lite", "terminal.control", "tools/lite");
    await rm(dir, { recursive: true });
    expect(await reply(gateway.send("DELETE", "/api/app-grants/tools%2Flite/terminal.control"))).toEqual({ ok: true, result: null });
    expect(await grantsFile()).not.toContain("terminal.control");
    expect(await reply(gateway.send("DELETE", "/api/app-grants/lite/root"))).toEqual(failure("invalid_request"));
    expect(await reply(gateway.send("DELETE", "/api/app-grants/..%2Fx/terminal.control"))).toEqual(failure("invalid_request"));
  });

  it("revokes on the router the whole gateway falls back to", async () => {
    await installApp(home, "lite", { dir: "tools/lite", permissions: ["terminal.control"] });
    await installApp(home, "term", { permissions: ["terminal.control"] });
    const app = new Hono({ router: new TrieRouter() });
    app.use("*", authMiddleware(TOKEN));
    registerAppOs(app, { homePath: home, terminal: null, terminalOwnerIds: [OWNER] });
    const gateway = createGateway(home);
    for (const [path, identity] of [["tools%2Flite", "tools/lite"], ["tools/lite", "tools/lite"], ["term", "term"]] as const) {
      await grant(gateway, identity, "terminal.control");
      const response = await app.request(`/api/app-grants/${path}/terminal.control`, { method: "DELETE", headers: platformHeaders() });
      expect([path, response.status]).toEqual([path, 200]);
      expect(await grantsFile()).not.toContain("terminal.control");
    }
  });

  it("answers unavailable for a malformed file and leaves it as it was", async () => {
    await installApp(home, "term", { permissions: ["terminal.control"] });
    await writeFile(join(home, "system/app-os-grants.json"), "{ broken");
    const gateway = createGateway(home);
    expect(await reply(gateway.send("GET", "/api/app-grants"))).toEqual(failure("unavailable"));
    expect(await grant(gateway, "term", "terminal.control")).toEqual(failure("unavailable"));
    expect(await reply(gateway.send("DELETE", "/api/app-grants/term/terminal.control"))).toEqual(failure("unavailable"));
    expect(await grantsFile()).toBe("{ broken");
  });

  it("refuses a wrong or missing installation and stores nothing", async () => {
    await installApp(home, "term", { permissions: ["terminal.control"] });
    await installApp(home, "twin", { permissions: ["terminal.control"] });
    const gateway = createGateway(home);
    const body = { app: "term", scope: "terminal.control" };
    expect(await post(gateway, body)).toEqual(failure("invalid_request"));
    for (const installation of ["0".repeat(64), await installationOf(home, "twin")]) {
      expect(await post(gateway, { ...body, installation })).toEqual(failure("conflict"));
    }
    await expect(grantsFile()).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses an approval for an app that was replaced while the owner was asked", async () => {
    const declared = { permissions: ["terminal.control"] };
    const dir = await installApp(home, "term", declared);
    const gateway = createGateway(home);
    const request = () => reply(gateway.call("permissions.request", { scope: "terminal.control" }));
    const asked = await request();
    if (asked.ok || !asked.error.installation) throw new Error("expected an approval request");
    const approval = { app: "term", scope: "terminal.control", installation: asked.error.installation };
    await rename(dir, join(home, "old"));
    await installApp(home, "term", declared);
    expect(await post(gateway, approval)).toEqual(failure("conflict"));
    await expect(grantsFile()).rejects.toMatchObject({ code: "ENOENT" });
    expect(await request()).toMatchObject({ ok: false, error: { code: "approval_required" } });
    await rm(dir, { recursive: true });
    await rename(join(home, "old"), dir);
    expect(await request()).toEqual(asked);
    // The installation the owner was asked about takes the approval.
    expect(await post(gateway, approval)).toEqual({ ok: true, result: null });
  });

  it("checks the installation when its write runs, not when the request arrives", async () => {
    const declared = { permissions: ["terminal.control"] };
    const dir = await installApp(home, "term", declared);
    const gateway = createGateway(home);
    const installation = await installationOf(home, "term");
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const earlier = gateway.handle.grants.grant(async () => { await gate; throw new Error("earlier write refused"); }, "agents.run");
    const refused = expect(earlier).rejects.toThrow("earlier write refused");
    const approval = post(gateway, { app: "term", scope: "terminal.control", installation });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await rename(dir, join(home, "old"));
    await installApp(home, "term", declared);
    release();
    await refused;
    expect(await approval).toEqual(failure("conflict"));
    await expect(grantsFile()).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("answers too_large when 256 installed apps already hold approvals", async () => {
    await installApp(home, "term", { permissions: ["terminal.control"] });
    const names = Array.from({ length: 256 }, (_, index) => `a${index}`);
    for (const name of names) await installApp(home, name);
    await writeFile(join(home, "system/app-os-grants.json"), JSON.stringify({
      version: 1, apps: await Promise.all(names.map(async (app) => ({ app, binding: await bindingOf(home, app), scopes: ["agents.run"] }))),
    }));
    expect(await grant(createGateway(home), "term", "terminal.control")).toEqual(failure("too_large"));
  });

  it("names the owner's session in the activity log", async () => {
    await installApp(home, "term", { permissions: ["terminal.control"] });
    const gateway = createGateway(home);
    await grant(gateway, "term", "terminal.control");
    await reply(gateway.send("DELETE", "/api/app-grants/term/terminal.control"));
    const log = await readFile(join(home, "system/activity.log"), "utf8");
    expect(log.match(/App approval .*/g)).toEqual(["granted", "revoked"].map((action) => `App approval ${action}: app=term scope=terminal.control source=owner:${OWNER}`));
  });

  it("limits the body of both mutations", async () => {
    const gateway = createGateway(home);
    const body = JSON.stringify({ app: "a".repeat(16 * 1024), scope: "agents.run" });
    for (const [method, path] of [["POST", "/api/app-grants"], ["DELETE", "/api/app-grants/term/agents.run"]] as const) {
      const response = await gateway.send(method, path, body, undefined);
      expect([response.status, await response.json()]).toEqual([413, failure("too_large")]);
    }
  });
});
