import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_ERROR_MESSAGES, AppOsGrantListSchema, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { createGateway, stubManagedEnv } from "./gateway";
import { createHome, installApp, removeHome } from "./helpers";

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
  const grant = (gateway: ReturnType<typeof createGateway>, app: string, scope: string) => reply(gateway.send("POST", "/api/app-grants", { app, scope }));
  async function list(gateway: ReturnType<typeof createGateway>) {
    const answer = await reply(gateway.send("GET", "/api/app-grants"));
    if (!answer.ok) throw new Error(answer.error.code);
    return AppOsGrantListSchema.parse(answer.result).apps;
  }

  it("refuses an ineligible app, an undeclared scope, an ordinary scope and a bad body, and stores nothing", async () => {
    await installApp(home, "term", { permissions: ["terminal.list", "terminal.observe"] });
    await installApp(home, "copied", { permissions: ["terminal.control"], manifest: { forked_from: { slug: "x" } } });
    const gateway = createGateway(home);
    expect(await grant(gateway, "missing", "terminal.control")).toEqual(failure("denied"));
    expect(await grant(gateway, "copied", "terminal.control")).toEqual(failure("denied"));
    expect(await grant(gateway, "term", "terminal.control")).toEqual(failure("undeclared", "terminal.control"));
    expect(await grant(gateway, "term", "apps.write")).toEqual(failure("undeclared", "apps.write"));
    expect(await grant(gateway, "term", "terminal.list")).toEqual(failure("invalid_request"));
    expect(await grant(gateway, "term", "root")).toEqual(failure("invalid_request"));
    expect(await reply(gateway.send("POST", "/api/app-grants", { app: "term", scope: "terminal.observe", name: "x" }))).toEqual(failure("invalid_request"));
    await expect(grantsFile()).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("lists approved apps by manifest name and leaves out apps that are gone", async () => {
    const gateway = createGateway(home);
    await installApp(home, "lite", { dir: "tools/lite", name: "Terminal Lite", permissions: ["terminal.control"] });
    const gone = await installApp(home, "gone", { permissions: ["terminal.control"] });
    await installApp(home, "none", { permissions: ["terminal.control"] });
    for (const app of ["lite", "gone"]) expect(await grant(gateway, app, "terminal.control")).toEqual({ ok: true, result: null });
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

  it("revokes by slug, by nested identity, encoded or not, and after the app is gone", async () => {
    const gateway = createGateway(home);
    const dir = await installApp(home, "lite", { dir: "tools/lite", permissions: ["terminal.control"] });
    for (const path of ["lite", "tools%2Flite", "tools/lite"]) {
      await grant(gateway, "lite", "terminal.control");
      expect(await grantsFile()).toContain("terminal.control");
      expect(await reply(gateway.send("DELETE", `/api/app-grants/${path}/terminal.control`))).toEqual({ ok: true, result: null });
      expect(await grantsFile()).not.toContain("terminal.control");
    }
    await grant(gateway, "lite", "terminal.control");
    await rm(dir, { recursive: true });
    expect(await reply(gateway.send("DELETE", "/api/app-grants/tools%2Flite/terminal.control"))).toEqual({ ok: true, result: null });
    expect(await grantsFile()).not.toContain("terminal.control");
    expect(await reply(gateway.send("DELETE", "/api/app-grants/lite/root"))).toEqual(failure("invalid_request"));
    expect(await reply(gateway.send("DELETE", "/api/app-grants/..%2Fx/terminal.control"))).toEqual(failure("invalid_request"));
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

  it("answers too_large when 256 apps already hold approvals", async () => {
    await installApp(home, "term", { permissions: ["terminal.control"] });
    await writeFile(join(home, "system/app-os-grants.json"), JSON.stringify({
      version: 1, apps: Array.from({ length: 256 }, (_, index) => ({ app: `a${index}`, binding: "1:1", scopes: ["agents.run"] })),
    }));
    expect(await grant(createGateway(home), "term", "terminal.control")).toEqual(failure("too_large"));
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
