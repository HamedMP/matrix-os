import { lstat, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_FILES_BRIDGE_PATH } from "../../../packages/contracts/src/app-files";
import type { AppOsScope } from "../../../packages/contracts/src/app-os";
import { appsWriteAllowed } from "../../../packages/gateway/src/app-os/authorize";
import { registerAppOs } from "../../../packages/gateway/src/server/app-os-routes";
import { registerBridgeFileRoutes } from "../../../packages/gateway/src/server/bridge-file-routes";
import { bindingOf, installationOf } from "../app-os/helpers";
import { createHarness, errorCode, installApp, type AppFileHarness } from "./helpers";

// Fault detected: an app that may edit the owner's documents changes the code of another app, which runs with that app's approvals.
const OWNER = "owner";
const text = (value: string) => Buffer.from(value).toString("base64");
let harness: AppFileHarness;
let app: Hono;

beforeEach(async () => {
  vi.stubEnv("MATRIX_USER_ID", OWNER);
  harness = await createHarness({ install: { slug: "editor", permissions: ["files", "apps.write"] } });
  await installApp(harness.home, { slug: "victim" });
  app = new Hono();
  app.use("*", async (context, next) => {
    context.set("authContextReady" as never, true as never);
    context.set("platformUserId" as never, OWNER as never);
    await next();
  });
  const env = { MATRIX_USER_ID: OWNER, NODE_ENV: "production" };
  const appOs = registerAppOs(app, { homePath: harness.home, env, terminal: null, terminalOwnerIds: [OWNER] });
  registerBridgeFileRoutes(app, { homePath: harness.home, env, appFileApprovals: appOs.fileApprovals });
});
afterEach(async () => { vi.unstubAllEnvs(); await harness.cleanup(); });

const send = (method: string, path: string, body?: unknown) => app.request(path, {
  method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
/** Sends exactly what it is given. Without an installation it is a host from before the field. */
const sendFiles = (input: unknown, name: string, installation?: string) =>
  send("POST", APP_FILES_BRIDGE_PATH, { app: name, input, ...(installation === undefined ? {} : { installation }) });
/** As a window of the app that is installed now. */
const files = async (input: unknown, name = "editor") => sendFiles(input, name, await installationOf(harness.home, name));
const write = (path: string, extra: object = {}) => files({ kind: "files.write", path, contentBase64: text("new"), ifVersion: null, ...extra });
async function outcome(response: Promise<Response>): Promise<string> {
  const settled = await response;
  return settled.status === 200 ? "ok" : `${settled.status} ${await errorCode(settled)}`;
}
const call = async (body: object) => await (await send("POST", "/api/app-os/call", { app: "editor", ...body })).json() as object;
async function request(): Promise<object> {
  // The host reads the installation before it loads the app.
  const { result } = await call({ operation: "os.describe", input: {} }) as { result: { installation: string } };
  return call({ operation: "permissions.request", input: { scope: "apps.write" }, installation: result.installation });
}
async function approve(): Promise<void> {
  // As a host does: ask, then approve the installation that was asked about.
  const asked = await request();
  expect(asked).toMatchObject({ ok: false, error: { code: "approval_required", scope: "apps.write" } });
  const { installation } = (asked as { error: { installation: string } }).error;
  expect(await (await send("POST", "/api/app-grants", { app: "editor", scope: "apps.write", installation })).json()).toEqual({ ok: true, result: null });
  expect(await request()).toEqual({ ok: true, result: { granted: true } });
}

describe("app file writes under apps/", () => {
  it("refuses every write and mkdir without the approval, and changes nothing", async () => {
    const manifest = join(harness.home, "apps/victim/matrix.json");
    const before = await readFile(manifest, "utf8");
    const { version } = await (await files({ kind: "files.stat", path: "apps/victim/matrix.json" })).json() as { version: string };
    expect(await outcome(write("apps/victim/matrix.json", { ifVersion: version }))).toBe("403 forbidden");
    expect(await outcome(write("apps/victim/index.html"))).toBe("403 forbidden");
    expect(await outcome(write("apps/planted/deep/matrix.json", { createParents: true }))).toBe("403 forbidden");
    expect(await outcome(files({ kind: "files.mkdir", path: "apps/planted" }))).toBe("403 forbidden");
    expect(await outcome(files({ kind: "files.mkdir", path: "apps" }))).toBe("403 forbidden");
    expect(await readFile(manifest, "utf8")).toBe(before);
    await expect(lstat(join(harness.home, "apps/planted"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(harness.home, "apps/victim/index.html"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps reads of apps/ and writes elsewhere as they were", async () => {
    expect(await outcome(files({ kind: "files.read", path: "apps/victim/matrix.json" }))).toBe("ok");
    expect(await outcome(write("docs/a.txt", { createParents: true }))).toBe("ok");
    expect(await outcome(write("apps-notes.txt"))).toBe("ok");
    expect(await outcome(write("docs/apps/a.txt", { createParents: true }))).toBe("ok");
    expect(await outcome(files({ kind: "files.mkdir", path: "docs/more" }))).toBe("ok");
  });

  it("allows it after the approval, and stops after a revoke or a dropped declaration", async () => {
    await approve();
    expect(await outcome(write("apps/victim/index.html"))).toBe("ok");
    expect(await readFile(join(harness.home, "apps/victim/index.html"), "utf8")).toBe("new");
    expect(await outcome(files({ kind: "files.mkdir", path: "apps/fresh" }))).toBe("ok");
    // The approval is the editor's alone.
    expect(await outcome(files({ kind: "files.mkdir", path: "apps/other" }, "victim"))).toBe("403 forbidden");
    await send("DELETE", "/api/app-grants/editor/apps.write");
    expect(await outcome(write("apps/victim/two.html"))).toBe("403 forbidden");
    await approve();
    await installApp(harness.home, { slug: "editor", permissions: ["files"] });
    expect(await outcome(write("apps/victim/two.html"))).toBe("403 forbidden");
  });

  it("still needs the files permission", async () => {
    await approve();
    await installApp(harness.home, { slug: "editor", permissions: ["apps.write"] });
    expect(await outcome(write("apps/victim/index.html"))).toBe("403 forbidden");
  });

  it("answers unavailable while the approvals cannot be read", async () => {
    await writeFile(join(harness.home, "system/app-os-grants.json"), "{");
    expect(await outcome(write("apps/victim/index.html"))).toBe("503 unavailable");
    expect(await outcome(write("notes.txt"))).toBe("ok");
  });

  it("finds the apps directory behind another name", async () => {
    // Stands in for a case-insensitive disk or a moved directory: two names, one directory.
    await rename(join(harness.home, "apps"), join(harness.home, "code"));
    await symlink(join(harness.home, "code"), join(harness.home, "apps"));
    expect(await outcome(write("code/victim/index.html"))).toBe("403 forbidden");
    expect(await outcome(files({ kind: "files.mkdir", path: "code/fresh" }))).toBe("403 forbidden");
    await expect(lstat(join(harness.home, "code/fresh"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not mistake another directory for apps by its case, while apps exists", async () => {
    await mkdir(join(harness.home, "Apps"));
    expect(await outcome(write("Apps/list.txt"))).toBe("ok");
  });

  it("is refused by a file route that has no approval check", async () => {
    expect(await outcome(harness.post({ kind: "files.mkdir", path: "apps/fresh" }, "editor"))).toBe("403 forbidden");
    expect(await outcome(harness.post({ kind: "files.mkdir", path: "docs" }, "editor"))).toBe("ok");
  });
});

describe("the installation of an app file request", () => {
  // Fault detected: a window of a replaced app changes files with its successor's approval.
  const mutations = (dir: string) => [
    { kind: "files.write", path: `${dir}/new.html`, contentBase64: text("new"), ifVersion: null },
    { kind: "files.mkdir", path: `${dir}/fresh` },
  ];
  const outcomes = (dir: string, installation?: string) =>
    Promise.all(mutations(dir).map((input) => outcome(sendFiles(input, "editor", installation))));
  const refused = ["403 forbidden", "403 forbidden"];
  const missing = async (dir: string) => {
    for (const name of ["new.html", "fresh"]) {
      await expect(lstat(join(harness.home, dir, name))).rejects.toMatchObject({ code: "ENOENT" });
    }
  };

  it("is needed under apps/ even with the approval, and is the editor's own", async () => {
    await approve();
    expect(await outcomes("apps/victim")).toEqual(refused);
    expect(await outcomes("apps/victim", await installationOf(harness.home, "victim"))).toEqual(refused);
    await missing("apps/victim");
    expect(await outcomes("apps/victim", await installationOf(harness.home, "editor"))).toEqual(["ok", "ok"]);
  });

  it("stops every change from a replaced app's window, but not reads", async () => {
    const old = await installationOf(harness.home, "editor");
    await mkdir(join(harness.home, "docs"));
    expect(await outcomes("docs", old)).toEqual(["ok", "ok"]);
    await rename(join(harness.home, "apps/editor"), join(harness.home, "old-editor"));
    await installApp(harness.home, { slug: "editor", permissions: ["files", "apps.write"] });
    await approve();
    for (const dir of ["apps/victim", "other"]) {
      await mkdir(join(harness.home, dir), { recursive: true });
      expect(await outcomes(dir, old)).toEqual(refused);
      await missing(dir);
    }
    expect(await outcome(sendFiles({ kind: "files.read", path: "docs/new.html" }, "editor", old))).toBe("ok");
    expect(await outcomes("apps/victim", await installationOf(harness.home, "editor"))).toEqual(["ok", "ok"]);
  });

  it("may be missing outside apps/ and from reads", async () => {
    expect(await outcome(sendFiles({ kind: "files.read", path: "apps/victim/matrix.json" }, "editor"))).toBe("ok");
    await mkdir(join(harness.home, "docs"));
    expect(await outcomes("docs")).toEqual(["ok", "ok"]);
  });

  it("is compared with the app whose approval is read, even if the app is replaced in between", async () => {
    const editor = join(harness.home, "apps/editor");
    await installApp(harness.home, { slug: "next", permissions: ["files", "apps.write"] });
    const installation = async ({ identity, binding }: { identity: string; binding: string }) => `${identity} ${binding}`;
    const next = { identity: "editor", binding: await bindingOf(harness.home, "next") };
    const asked: string[] = [];
    const grants = { installation, scopes: async (app: { binding: string }): Promise<AppOsScope[]> => {
      asked.push(app.binding);
      await rename(editor, join(harness.home, `old-${asked.length}`));
      await rename(join(harness.home, "apps/next"), editor);
      return ["apps.write"];
    } };
    const allowed = (installation: string) => appsWriteAllowed({ homePath: harness.home, grants }, "editor", installation);
    const before = await bindingOf(harness.home, "editor");
    expect(await allowed(await installation(next))).toBe(false);
    expect(await allowed(await installation({ identity: "editor", binding: before }))).toBe(true);
    expect(asked).toEqual([before]);
  });
});

describe("protected apps path while the directory is missing", () => {
  it("treats every spelling of apps as the apps directory", async () => {
    const { isAppsSubtree } = await import("../../../packages/gateway/src/app-files/apps-write");
    await rm(join(harness.home, "apps"), { recursive: true });
    for (const [path, expected] of [["apps", true], ["APPS/x", true], ["appſ/x", true], ["apps2/x", false], ["docs/apps", false]] as const) {
      expect([path, await isAppsSubtree(harness.home, join(harness.home, path))]).toEqual([path, expected]);
    }
  });
});
