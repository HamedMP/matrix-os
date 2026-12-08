import { describe, expect, it } from "vitest";
import { createGuardianApp } from "../../packages/guardian/src/app.js";

describe("guardian http app", () => {
  it("answers health checks with a coarse ok", async () => {
    const response = await createGuardianApp().request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("serves no ingestion routes unless configured", async () => {
    expect((await createGuardianApp().request("/cases")).status).toBe(404);
    expect((await createGuardianApp().request("/ingest/pubsub", { method: "POST" })).status).toBe(404);
    expect((await createGuardianApp().request("/fleet/boom/ack", { method: "POST" })).status).toBe(404);
  });

  it("serves the fleet acknowledgement route when configured", async () => {
    const token = "t".repeat(40);
    const app = createGuardianApp({ fleet: { serviceToken: token, fleet: { ack: async () => 1 } } });
    const response = await app.request("/fleet/boom/ack", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
  });
});
