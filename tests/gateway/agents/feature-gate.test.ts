import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountAgentOrchestration, type AgentOrchestrationMount } from "../../../packages/gateway/src/server/agents-routes.js";
import { createAgentsTestDb, OWNER } from "./support.js";

/** D25: flags come from WS-2's featureGate port at request time; the MATRIX_FLAGS stub only when the port is absent. */
describe("agents feature gate (D25)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let mount: AgentOrchestrationMount | null = null;
  beforeEach(async () => { fixture = await createAgentsTestDb(); });
  afterEach(async () => {
    await mount?.close();
    mount = null;
    await fixture.close();
  });

  function setup(options: { gate: { on: boolean } | null; env?: Record<string, string> }) {
    const app = new Hono();
    mount = mountAgentOrchestration({
      app, upgradeWebSocket: (() => () => new Response(null)) as never, db: fixture.db, ownerIds: [OWNER],
      getPrincipal: () => ({ userId: OWNER, source: "jwt" }), env: options.env ?? {},
      featureGate: () => (options.gate ? { isEnabled: async (flag: string) => flag === "studio_v2_agents" && options.gate!.on } : null),
    });
    return app;
  }

  it("answers 503 while the gate is off without starting anything, then starts on the first request it lets through", async () => {
    const gate = { on: false };
    const app = setup({ gate });
    const off = await app.request("/api/agents/inbox/counts");
    expect(off.status).toBe(503);
    expect(mount!.started()).toBeNull();
    gate.on = true;
    const on = await app.request("/api/agents/inbox/counts");
    expect(on.status).toBe(200);
    expect(mount!.started()).not.toBeNull();
  });

  it("the host kill switch wins over the gate", async () => {
    const app = setup({ gate: { on: true }, env: { MATRIX_STUDIO_V2_AGENTS: "off" } });
    expect((await app.request("/api/agents/inbox/counts")).status).toBe(503);
  });

  it("falls back to the MATRIX_FLAGS stub only when no gate is provided, and fails closed", async () => {
    expect((await setup({ gate: null }).request("/api/agents/inbox/counts")).status).toBe(503);
    await mount!.close();
    expect((await setup({ gate: null, env: { MATRIX_FLAGS: "all" } }).request("/api/agents/inbox/counts")).status).toBe(200);
  });
});
