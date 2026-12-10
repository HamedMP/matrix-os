import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  HatchDraftListResponseSchema, HatchDraftResponseSchema, RabbitProfileResponseSchema, RabbitTemplateVersionSchema,
} from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";
import { answerTemplateSession, RECIPIENT_MACHINE, SOURCE_MACHINE, templateRuntimeEnv, templateSessionHeaders } from "./template-support.js";

let harness: Awaited<ReturnType<typeof createRabbitHarness>> | undefined;
let destination: Awaited<ReturnType<typeof createRabbitHarness>> | undefined;
afterEach(async () => { await Promise.all([harness?.close(), destination?.close()]); harness = undefined; destination = undefined; });

describe("portable Rabbit template routes", () => {
  it("exports from the owner runtime and imports one scrubbed draft into the authenticated recipient account", async () => {
    const fetchVerify: typeof fetch = async (input, init) => answerTemplateSession(new URL(String(input)), init);
    harness = await createRabbitHarness({ env: templateRuntimeEnv(OWNER, "source", "source-slot", SOURCE_MACHINE), templateStoreFetch: fetchVerify });
    destination = await createRabbitHarness({ env: templateRuntimeEnv(OTHER, "receiver", "recipient-slot", RECIPIENT_MACHINE), templateStoreFetch: fetchVerify });
    const { id: rabbitId } = await harness.createAgent(OWNER, "Pixel", 1);
    const profilePath = `/api/rabbits/${rabbitId}/profile`;
    const { profile } = RabbitProfileResponseSchema.parse(await (await harness.request(profilePath)).json());
    const saved = await harness.request(`/api/rabbits/${rabbitId}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: profile.revision, purpose: "Check CI after lunch", workIdentity: { email: "pixel@example.com" } }),
    });
    expect(saved.status).toBe(200);

    const exportPath = `/api/rabbits/${rabbitId}/template`;
    expect((await harness.request(exportPath, { headers: templateSessionHeaders, user: OTHER })).status).toBe(403);
    expect((await harness.request(exportPath, { headers: templateSessionHeaders, scopes: "rabbits.read" })).status).toBe(403);
    expect((await destination.request(exportPath, { headers: templateSessionHeaders, user: OTHER })).status).toBe(404);
    const exported = await harness.request(exportPath, { headers: templateSessionHeaders });
    expect(exported.status).toBe(200);
    expect(exported.headers.get("cache-control")).toBe("private, no-store");
    const exportedBody = await exported.text();
    const version = RabbitTemplateVersionSchema.parse(JSON.parse(exportedBody));
    const { template } = version;
    expect(exportedBody).not.toContain("pixel@example.com");

    const list = async (user: string) => HatchDraftListResponseSchema.parse(await (await (user === OWNER ? harness! : destination!).request("/api/rabbits/drafts", { user })).json()).drafts;
    const send = (body: string, extra: { user?: string | null; scopes?: string } = {}) =>
      destination!.request("/api/rabbits/templates/import-file?clientRequestId=req_import_pixel", { method: "POST", headers: templateSessionHeaders, body, user: OTHER, ...extra });
    expect((await send(JSON.stringify(template), { scopes: "rabbits.write" })).status).toBe(403);
    expect((await send(JSON.stringify(template), { user: null })).status).toBe(401);
    const unsafe = { ...template, character: { ...template.character, homeComputerId: "build-server" } };
    expect((await send(JSON.stringify(unsafe))).status).toBe(400);
    expect((await send(JSON.stringify({ ...version, sha256: "1".repeat(64) }))).status).toBe(400);
    expect((await send("é".repeat(32_769))).status).toBe(400);
    expect(await list(OTHER)).toEqual([]);

    const created = await send(exportedBody);
    expect(created.status).toBe(201);
    const first = HatchDraftResponseSchema.parse(await created.json()).draft;
    expect(first).toMatchObject({ source: "import", payload: { name: "Pixel", purpose: "Check CI after lunch", autonomy: "ask_risky" } });
    expect(first.payload).not.toHaveProperty("workIdentity");
    const retried = await send(stringify(template));
    expect(retried.status).toBe(200);
    expect(HatchDraftResponseSchema.parse(await retried.json()).draft.draftId).toBe(first.draftId);
    expect(await list(OTHER)).toHaveLength(1);
    expect(await list(OWNER)).toEqual([]);
  });
});
