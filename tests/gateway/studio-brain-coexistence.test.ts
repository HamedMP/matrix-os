import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { expect, it, vi } from "vitest";
import { encodeChatExpectedTargetHeader, CHAT_EXPECTED_TARGET_HEADER } from "@matrix-os/contracts";
import { createCompanyBrainReadinessService } from "../../packages/gateway/src/onboarding/company-brain-readiness.js";
import { createCompanyBrainRoutes } from "../../packages/gateway/src/onboarding/company-brain-routes.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { startStudioV2, type StudioV2StartupContext } from "../../packages/gateway/src/server/studio-v2-startup.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

it("serves Company Brain onboarding beside the selected owner's personal vault", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "studio-brain-coexistence-"));
  const db = new Kysely({ dialect: (await createTestPGlite()).dialect });
  const ownerId = "user_brain_owner";
  const target = { ownerId, machineId: "machine-brain-owner", runtimeSlot: "primary" };
  const env = { MATRIX_FLAGS: "studio_v2,studio_v2_brain", MATRIX_MACHINE_ID: target.machineId, MATRIX_RUNTIME_SLOT: target.runtimeSlot };
  const app = new Hono();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    const principal = c.req.header("x-test-principal");
    if (principal) setPlatformVerifiedPrincipal(c, principal);
    await next();
  });
  app.route("/api/company-brain", createCompanyBrainRoutes({ service: createCompanyBrainReadinessService() }));
  const studio = await startStudioV2({ app, env, homePath, ownerId, ownerIds: [ownerId], ownerKysely: db } as StudioV2StartupContext, vi.fn());
  const principalHeaders = { "x-test-principal": ownerId, "content-type": "application/json" };
  const companyRead = () => app.request("/api/company-brain/readiness", { headers: principalHeaders });
  const notePath = "Inbox/Private.md";
  const note = "/api/brain/notes";
  const query = `${note}?path=${encodeURIComponent(notePath)}`;
  const targetHeaders = (machineId = target.machineId) => ({
    ...principalHeaders, [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader({ ...target, machineId }),
  });
  try {
    expect(await (await companyRead()).json()).toMatchObject({ status: "needs_context" });
    expect((await app.request("/api/company-brain/context", { method: "POST", headers: principalHeaders,
      body: JSON.stringify({ type: "product_decision", title: "Company context", summary: "Plan the release.", source: "notes/plan", visibility: "owner_only" }),
    })).status).toBe(200);
    const write = await app.request(note, { method: "PUT", headers: targetHeaders(),
      body: JSON.stringify({ path: notePath, content: "# Private note", baseEtag: null }),
    });
    expect(write.status).toBe(200);
    expect(await (await app.request(query, { headers: targetHeaders() })).json()).toMatchObject({ content: "# Private note" });
    expect((await app.request(query, { headers: targetHeaders("machine-other") })).status).toBe(403);
    expect((await app.request(query, { headers: { "x-test-principal": "another_user" } })).status).toBe(403);
    env.MATRIX_FLAGS = "";
    expect((await app.request(query, { headers: targetHeaders() })).status).toBe(503);
    expect(await (await companyRead()).json()).toMatchObject({ status: "ready", items: [expect.objectContaining({ title: "Company context" })] });
  } finally {
    await studio.close();
    await db.destroy();
    await rm(homePath, { recursive: true, force: true });
  }
});
