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
  });
});
