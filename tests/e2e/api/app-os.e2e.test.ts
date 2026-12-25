import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startTestGateway, type TestGateway } from "../fixtures/gateway.js";

// Fault detected: the App OS routes or their approval check are not wired into the real gateway.
describe("E2E: App OS API wiring", () => {
  let gateway: TestGateway;
  beforeAll(async () => {
    vi.stubEnv("MATRIX_USER_ID", undefined);
    vi.stubEnv("MATRIX_CLERK_USER_ID", undefined);
    vi.stubEnv("MATRIX_TERMINAL_RUNTIME_SOCKET", "/nonexistent/terminal-runtime.sock");
    gateway = await startTestGateway();
    const directory = join(gateway.homePath, "apps", "os-e2e");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "matrix.json"), JSON.stringify({
      name: "OS E2E", slug: "os-e2e", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
      scope: "personal", listingTrust: "first_party", permissions: ["terminal.list"],
    }));
    // The app index is cached for one second.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
  });
  afterAll(async () => {
    try { await gateway?.close(); }
    finally { vi.unstubAllEnvs(); }
  });

  const call = async (path: string, body?: unknown) => {
    const response = await gateway.request(path, body === undefined ? undefined : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  it("serves calls and approvals, and asks before agent work", async () => {
    const { installation } = (await call("/api/app-os/call", { app: "os-e2e", operation: "os.describe", input: {} })).body.result;
    const submit = { app: "os-e2e", operation: "kernel.submit", input: { context: "hello" }, installation };
    const asked = await call("/api/app-os/call", submit);
    expect(asked).toMatchObject({ status: 200, body: { ok: false, error: { code: "approval_required", scope: "agents.run", installation } } });
    expect(await call("/api/app-grants", { app: "os-e2e", scope: "agents.run", installation })).toEqual({ status: 200, body: { ok: true, result: null } });
    expect(await call("/api/app-os/call", submit)).toEqual({ status: 200, body: { ok: true, result: { accepted: true } } });
    expect(await call("/api/app-grants")).toEqual({ status: 200, body: { ok: true, result: { apps: [{ app: "os-e2e", name: "OS E2E", scopes: ["agents.run"] }] } } });
  });

  it("ends an approval when the file API or anything else removes the app", async () => {
    const approve = async () => {
      const { installation } = (await call("/api/app-os/call", { app: "os-e2e", operation: "os.describe", input: {} })).body.result;
      expect((await call("/api/app-grants", { app: "os-e2e", scope: "agents.run", installation })).body).toEqual({ ok: true, result: null });
    };
    const approvals = () => readFileSync(join(gateway.homePath, "system/app-os-grants.json"), "utf8");
    const manifest = join(gateway.homePath, "apps/os-e2e/matrix.json");
    const content = readFileSync(manifest, "utf8");
    await approve();
    const { installation } = (await call("/api/app-os/call", { app: "os-e2e", operation: "os.describe", input: {} })).body.result;
    expect((await call("/api/files/delete", { path: "apps/os-e2e/matrix.json" })).status).toBe(200);
    expect(approvals()).not.toContain("os-e2e");
    writeFileSync(manifest, content);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    // The window of the removed app, in the directory that was kept.
    expect((await call("/api/app-os/call", { app: "os-e2e", operation: "kernel.submit", input: { context: "hello" }, installation })).body)
      .toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(readFileSync(join(gateway.homePath, "system/activity.log"), "utf8")).toContain("App approval ended: app=os-e2e scope=agents.run source=removed");
    await approve();
    expect(approvals()).toContain("os-e2e");
    expect((await gateway.request("/api/apps/os-e2e", { method: "DELETE" })).status).toBe(200);
    expect(approvals()).not.toContain("os-e2e");
    mkdirSync(join(gateway.homePath, "apps/os-e2e"));
    writeFileSync(manifest, content);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await approve();
    // Long enough for the file watcher, which polls, to know the manifest.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(approvals()).toContain("os-e2e");
    rmSync(manifest);
    await vi.waitFor(() => expect(approvals()).not.toContain("os-e2e"), { timeout: 20_000, interval: 250 });
    writeFileSync(manifest, content);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
  }, 60_000);

  it("reports the missing terminal runtime as unavailable", async () => {
    const { installation, operations } = (await call("/api/app-os/call", { app: "os-e2e", operation: "os.describe", input: {} })).body.result;
    expect(operations).toContainEqual({ name: "terminal.tabs.list", state: "unavailable" });
    expect(await call("/api/app-os/call", { app: "os-e2e", operation: "terminal.tabs.list", input: {}, installation }))
      .toMatchObject({ status: 200, body: { ok: false, error: { code: "unavailable" } } });
  });
});
