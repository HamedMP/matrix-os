import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HatchDraftListResponseSchema, HatchDraftResponseSchema, RabbitProfileResponseSchema, RabbitTemplateVersionSchema,
  type RabbitTemplateVersion,
} from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";
import { answerTemplateSession, RECIPIENT_MACHINE, SOURCE_MACHINE, templateRuntimeEnv, templateSessionHeaders } from "./template-support.js";

const publish = `/internal/containers/source/store/rabbit-templates/publish`;
const resolve = `/internal/containers/receiver/store/rabbit-templates/resolve`;
const importPath = "/api/rabbits/templates/import-link";
const signedLink = { url: "https://matrix-os.com/t/pixel-template", clientRequestId: "req_import_pixel" };
const authoring = { clientRequestId: "req_share_pixel", audience: { kind: "public" } };

const harnesses: Awaited<ReturnType<typeof createRabbitHarness>>[] = [];
afterEach(async () => { await Promise.all(harnesses.splice(0).map((harness) => harness.close())); });

describe("portable Rabbit template links", () => {
  it("publishes a scrubbed source version and freshly resolves every destination import before writing", async () => {
    let version: RabbitTemplateVersion | undefined;
    let rejected = false;
    let publishDenied = false;
    let badDigest = false;
    const fetchStore = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe("https://platform.fixture.invalid");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.redirect).toBe("error");
      expect(init?.method).toBe("POST");
      if (url.pathname.endsWith("/rabbit-template-sessions/verify")) return answerTemplateSession(url, init);
      const body = JSON.parse(String(init?.body));
      expect(url.searchParams.get("runtimeSlot")).toBe(body.runtimeSlot);
      expect(body).not.toHaveProperty("ownerId");
      if (url.pathname === publish) {
        expect(body).toMatchObject({ ...authoring, runtimeSlot: "source-slot" });
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-source-slot");
        if (publishDenied) return Response.json({ error: "not_found" }, { status: 404 });
        version = RabbitTemplateVersionSchema.parse(body.version);
        expect(JSON.stringify(version)).not.toContain("personal@example.com");
        return Response.json({ link: { slug: "pixel-template", version, audience: authoring.audience,
          requireSignIn: true, expiresAt: null, revokedAt: null } }, { status: 201 });
      }
      expect(url.pathname).toBe(resolve);
      expect(body).toEqual({ runtimeSlot: "recipient-slot", slug: "pixel-template" });
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-recipient-slot");
      if (rejected) return Response.json({ error: "not_found" }, { status: 404 });
      return Response.json({ version: badDigest ? { ...version, sha256: "1".repeat(64) } : version });
    });
    const storeCalls = () => fetchStore.mock.calls.filter(([input]) => new URL(String(input)).pathname.includes("/store/"));
    const source = await createRabbitHarness({ env: templateRuntimeEnv(OWNER, "source", "source-slot", SOURCE_MACHINE), templateStoreFetch: fetchStore });
    harnesses.push(source);
    const destination = await createRabbitHarness({ env: templateRuntimeEnv(OTHER, "receiver", "recipient-slot", RECIPIENT_MACHINE), templateStoreFetch: fetchStore });
    harnesses.push(destination);
    const { id } = await source.createAgent(OWNER, "Pixel", 1);
    const { profile } = RabbitProfileResponseSchema.parse(await (await source.request(`/api/rabbits/${id}/profile`)).json());
    const post = (body: object) => ({ method: "POST", headers: { ...templateSessionHeaders, "content-type": "application/json" }, body: JSON.stringify(body) });
    const saved = await source.request(`/api/rabbits/${id}`, { ...post({ baseRevision: profile.revision, purpose: "Check CI", workIdentity: { email: "personal@example.com" } }), method: "PATCH" });
    expect(saved.status).toBe(200);
    const publishPath = `/api/rabbits/${id}/template/publish`;
    expect((await source.request(publishPath, { ...post(authoring), user: OTHER })).status).toBe(403);
    expect((await source.request(publishPath, { ...post(authoring), scopes: "rabbits.write" })).status).toBe(403);
    expect(fetchStore).not.toHaveBeenCalled();
    const published = await source.request(publishPath, post(authoring));
    expect(published.status).toBe(201);
    expect((await published.json()).link.slug).toBe("pixel-template");

    const importLink = (body: object = signedLink) => destination.request(importPath, { ...post(body), user: OTHER });
    const drafts = async () => HatchDraftListResponseSchema.parse(await (await destination.request("/api/rabbits/drafts", { user: OTHER })).json()).drafts;
    expect((await destination.request(importPath, post(signedLink))).status).toBe(403);
    expect((await importLink({ ...signedLink, url: "https://matrix-os.com.example.com/t/pixel-template" })).status).toBe(400);
    expect((await importLink({ ...signedLink, runtimeSlot: "source-slot" })).status).toBe(400);
    expect(storeCalls()).toHaveLength(1);
    badDigest = true;
    expect((await importLink()).status).toBe(503);
    expect(await drafts()).toEqual([]);
    badDigest = false;
    const imported = await importLink();
    expect(imported.status).toBe(201);
    const { draft } = HatchDraftResponseSchema.parse(await imported.json());
    expect(draft).toMatchObject({ source: "import", payload: { name: "Pixel", purpose: "Check CI", autonomy: "ask_risky" } });
    const retry = await importLink();
    expect(retry.status).toBe(200);
    expect(HatchDraftResponseSchema.parse(await retry.json()).draft.draftId).toBe(draft.draftId);
    rejected = true;
    expect((await importLink()).status).toBe(404);
    expect((await importLink({ ...signedLink, clientRequestId: "req_import_again" })).status).toBe(404);
    expect(storeCalls()).toHaveLength(6);
    expect(await drafts()).toHaveLength(1);

    publishDenied = true;
    const denied = await source.request(publishPath, post(authoring));
    expect(denied.status).toBe(404);
    expect(await denied.json()).toMatchObject({ code: "not_found" });
  });
});
