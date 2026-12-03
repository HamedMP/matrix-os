import { describe, expect, it } from "vitest";
import { createGuardianApp } from "../../packages/guardian/src/app.js";

describe("guardian http app", () => {
  it("answers health checks with a coarse ok", async () => {
    const response = await createGuardianApp().request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("serves nothing else yet", async () => {
    expect((await createGuardianApp().request("/cases")).status).toBe(404);
  });
});
