import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { STUDIO_V2_MODULES } from "../../../../packages/gateway/src/server/studio-v2-startup";
import { OFFICE_FEATURE_GATE_PORT, startOfficeStudio } from "../../../../packages/gateway/src/office/gateway-wiring";
import { createOfficeGate } from "../../../../packages/gateway/src/office/home/gate";

function ports() {
  const values = new Map<string, unknown>();
  return {
    provide: (port: { id: string }, value: unknown) => { values.set(port.id, value); },
    get: (port: { id: string }) => (values.has(port.id) ? values.get(port.id) : null) as never,
    clear: () => values.clear(),
  };
}

describe("WS-10 Studio v2 module", () => {
  // Fault: the office home routes are not mounted by the gateway composer.
  it("is registered once in STUDIO_V2_MODULES", () => {
    expect(STUDIO_V2_MODULES.filter((module) => module.id === "ws10-office")).toHaveLength(1);
  });

  // Fault: the flag off leaves the routes serving, or a missing database answers 404 instead of 503.
  it("mounts the REST and bridge routes, which answer unavailable when the flag is off or there is no database", async () => {
    const app = new Hono();
    const notified: string[] = [];
    const handle = await startOfficeStudio({
      app, homePath: "/nonexistent", kysely: null, env: { MATRIX_FLAGS: "" },
      officeDocuments: { onAgentEdit: () => notified.push("bound") } as never, ports: ports(),
    });
    const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/api/office/home/list", { app: "docs", view: "recent" })).status).toBe(503);
    // The bridge admits an off gate only to say so to the owner; this request has no principal.
    expect((await post("/api/bridge/office", { app: "calendar", input: { kind: "home.enabled" } })).status).toBe(403);
    expect((await post("/api/bridge/office", { app: "docs", input: { kind: "home.list", view: "recent" } })).status).toBe(403);
    expect(notified).toEqual([]);
    handle.close();
  });

  // Fault: PostHog never reaches the office flag because the module reads only MATRIX_FLAGS (D25).
  it("reads the shared feature gate at request time, provided after the module started", async () => {
    const app = new Hono();
    const registry = ports();
    const handle = await startOfficeStudio({
      app, homePath: "/nonexistent", kysely: null, env: { MATRIX_FLAGS: "all" },
      officeDocuments: { onAgentEdit: () => undefined } as never, ports: registry,
    });
    const isEnabled = vi.fn(async () => false);
    registry.provide(OFFICE_FEATURE_GATE_PORT, { isEnabled });
    const response = await app.request("/api/office/home/list", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: "docs", view: "recent" }) });
    expect(response.status).toBe(503);
    expect(isEnabled).toHaveBeenCalledWith("studio_v2_office");
    handle.close();
  });
});

describe("createOfficeGate", () => {
  // Fault: the env stub overrides the shared gate, or a failing gate opens the routes or reads as an explicit off (Codex r9 P1 2).
  it("follows the shared gate when present, is unavailable when it throws, and uses the stub only without it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await createOfficeGate(() => ({ isEnabled: async () => true }), { MATRIX_FLAGS: "" })()).toBe("enabled");
    expect(await createOfficeGate(() => ({ isEnabled: async () => false }), { MATRIX_FLAGS: "all" })()).toBe("disabled");
    expect(await createOfficeGate(() => ({ isEnabled: async () => { throw new Error("posthog down"); } }), { MATRIX_FLAGS: "all" })()).toBe("unavailable");
    expect(await createOfficeGate(() => null, { MATRIX_FLAGS: "all" })()).toBe("enabled");
    expect(await createOfficeGate(() => null, {})()).toBe("disabled");
    warn.mockRestore();
  });

  // Fault: the host kill switch is skipped when the shared gate is installed, or only `off` is honoured (spec: MATRIX_OFFICE_HOME=0).
  it("turns the home off on the host kill switch before any flag source is asked", async () => {
    for (const value of ["0", "off", "false", " OFF ", "False"]) {
      const isEnabled = vi.fn(async () => true);
      expect(await createOfficeGate(() => ({ isEnabled }), { MATRIX_FLAGS: "all", MATRIX_OFFICE_HOME: value })()).toBe("disabled");
      expect(isEnabled).not.toHaveBeenCalled();
      expect(await createOfficeGate(() => null, { MATRIX_FLAGS: "all", MATRIX_OFFICE_HOME: value })()).toBe("disabled");
    }
    // Any other value leaves the decision to the flag source.
    for (const value of ["1", "on", ""]) {
      expect(await createOfficeGate(() => ({ isEnabled: async () => true }), { MATRIX_OFFICE_HOME: value })()).toBe("enabled");
      expect(await createOfficeGate(() => ({ isEnabled: async () => false }), { MATRIX_FLAGS: "all", MATRIX_OFFICE_HOME: value })()).toBe("disabled");
      expect(await createOfficeGate(() => null, { MATRIX_FLAGS: "all", MATRIX_OFFICE_HOME: value })()).toBe("enabled");
    }
  });
});
