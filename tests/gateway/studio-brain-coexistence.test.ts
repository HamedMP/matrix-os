import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { expect, it, vi } from "vitest";
import { encodeChatExpectedTargetHeader, CHAT_EXPECTED_TARGET_HEADER } from "@matrix-os/contracts";
import { VaultService } from "../../packages/gateway/src/brain/vault-service.js";
import { startBrain } from "../../packages/gateway/src/startup/brain.js";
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

it("keeps a pre-existing owner's vault idle while off and obeys the production snapshot after refresh", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "studio-brain-production-gate-"));
  const db = new Kysely<{ brain_items: { path: string } }>({ dialect: (await createTestPGlite()).dialect });
  const ownerId = "user_brain_owner";
  const env = {
    NODE_ENV: "production", MATRIX_FLAGS: "all", MATRIX_HANDLE: "brain-owner",
    PLATFORM_INTERNAL_URL: "https://platform.invalid", UPGRADE_TOKEN: "fixture-runtime-bearer",
  } satisfies NodeJS.ProcessEnv;
  const inbox = join(homePath, "brain", "Inbox");
  await mkdir(inbox, { recursive: true });
  await writeFile(join(inbox, "Existing.md"), "# Existing vault note");
  const stray = join(inbox, ".a.md.tmp-123e4567-e89b-42d3-a456-426614174000");
  await writeFile(stray, "interrupted save");
  const old = new Date(Date.now() - 20 * 60_000);
  await utimes(stray, old, old);
  let mode: "off" | "on" | "unavailable" = "off";
  const snapshot = vi.fn(async (_url: URL, _init: RequestInit) => mode === "unavailable"
    ? new Response(null, { status: 503 })
    : Response.json({ flags: { studio_v2: true, studio_v2_brain: mode === "on" } }));
  vi.stubGlobal("fetch", snapshot);
  const realNow = Date.now.bind(Date);
  let advance = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + advance);
  const app = new Hono();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, ownerId);
    await next();
  });
  const startup = await startStudioV2({ app, env, homePath, ownerId, ownerIds: [ownerId], ownerKysely: db } as StudioV2StartupContext, vi.fn());
  const paths = async () => (await db.selectFrom("brain_items").select("path").orderBy("path").execute()).map(({ path }) => path);
  try {
    expect((await db.introspection.getTables()).map(({name}) => name)).not.toContain("brain_items");
    expect(await readFile(stray, "utf8")).toBe("interrupted save");
    expect((await app.request("/api/brain/status")).status).toBe(503);
    expect(snapshot).toHaveBeenCalledWith(
      new URL("https://platform.invalid/internal/containers/brain-owner/feature-flags"),
      expect.objectContaining({ headers: expect.objectContaining({ authorization: "Bearer fixture-runtime-bearer" }), redirect: "error" }),
    );
    mode = "on";
    advance += 61_000;
    expect((await app.request("/api/brain/status")).status).toBe(200);
    await expect(readFile(stray, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await vi.waitFor(async () => expect(await paths()).toEqual(["Inbox/Existing.md"]), { timeout: 2500 });

    const polls = snapshot.mock.calls.length;
    advance += 61_000;
    mode = "unavailable";
    await writeFile(join(inbox, "WhileUnavailable.md"), "# New note while disabled");
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(polls + 1), { timeout: 2500 });
    expect((await app.request("/api/brain/status")).status).toBe(503);
    expect(await paths()).toEqual(["Inbox/Existing.md"]);

    mode = "on";
    advance += 16_000;
    expect((await app.request("/api/brain/status")).status).toBe(200);
    await vi.waitFor(async () => expect(await paths()).toEqual([
      "Inbox/Existing.md", "Inbox/WhileUnavailable.md",
    ]), { timeout: 2500 });
  } finally {
    await startup.close();
    clock.mockRestore();
    vi.unstubAllGlobals();
    await db.destroy();
    await rm(homePath, { recursive: true, force: true });
  }
});

it("starts catch-up after the owner gate drops during initialization of an existing vault", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "studio-brain-startup-catchup-"));
  const db = new Kysely<{ brain_items: { path: string } }>({ dialect: (await createTestPGlite()).dialect });
  const ownerId = "user_brain_owner";
  const inbox = join(homePath, "brain", "Inbox");
  await mkdir(inbox, { recursive: true });
  await writeFile(join(inbox, "Existing.md"), "# Existing vault note");
  let enabled = true;
  const isInitialized = VaultService.prototype.isInitialized;
  const dropGate = vi.spyOn(VaultService.prototype, "isInitialized").mockImplementationOnce(async function (this: VaultService) {
    const initialized = await isInitialized.call(this);
    enabled = false;
    return initialized;
  });
  const app = new Hono();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, ownerId);
    await next();
  });
  const brain = await startBrain({ app, homePath, db, ownerIds: [ownerId], flags: { isEnabled: async () => enabled } });
  try {
    expect((await app.request("/api/brain/status")).status).toBe(503);
    expect(await db.selectFrom("brain_items").select("path").execute()).toEqual([]);
    enabled = true;
    expect((await app.request("/api/brain/status")).status).toBe(200);
    await vi.waitFor(async () => expect(await db.selectFrom("brain_items").select("path").execute()).toEqual([
      { path: "Inbox/Existing.md" },
    ]), { timeout: 2500 });
  } finally {
    dropGate.mockRestore();
    await brain.close();
    await db.destroy();
    await rm(homePath, { recursive: true, force: true });
  }
});
