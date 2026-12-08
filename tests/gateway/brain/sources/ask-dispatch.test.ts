import { expect, it, vi } from "vitest";
import type { BotModelRoute } from "@matrix-os/contracts";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import type { BrainGoogleAskPolicy } from "../../../../packages/gateway/src/brain/ask/google-policy.js";
import type { BrainAnswerPort } from "../../../../packages/gateway/src/brain/ask/service.js";
import type { BrainGoogleSourcesPort } from "../../../../packages/gateway/src/brain/sources/google.js";
import { brainCopyHash, brainCopyRef } from "../../../../packages/gateway/src/brain/sources/provenance.js";
import { createBrainHarness, OWNER } from "../brain-test-support.js";

const connectionId = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
const consentId = "17bf5ee3-21b8-4ac2-8c89-e18b770feba6";
const route: BotModelRoute = { api: "openai-completions", modelId: "fixture", input: ["text"], contextWindow: 8192, maxOutputTokens: 256 };

const sources: BrainGoogleSourcesPort = {
  resolve: async () => ({
    connectionId, consentId, ownAddresses: ["me@example.org"], accessGranted: true,
    origin: { connectionId: googleContextOriginId(OWNER, connectionId, consentId), profileId: "brain-local", profileRevision: 1, purpose: "brain_personal_index" },
    retention: { choice: "until", deadline: new Date(Date.now() + 60_000).toISOString(), decisionId: "consent-1" },
    read: async (request) => request.method === "users.messages.list" ? { messages: [{ id: "m1" }] } : {
      id: "m1", internalDate: String(Date.now()), payload: { headers: [
        { name: "From", value: "Ana <ana@example.org>" },
        { name: "To", value: "me@example.org" },
        { name: "Subject", value: "Conference schedule" },
      ] },
    },
  }),
  grant: async () => true,
  revoke: async () => undefined,
};

it.each(["current", "pending purge", "older item version", "new receipt revision", "revoked route"] as const)("rechecks a Google snippet at dispatch (%s)", async (change) => {
  let allowed = true;
  let beforeDispatch: () => Promise<void> = async () => undefined;
  const deliver = vi.fn(() => "Conference [1].");
  const complete: BrainAnswerPort["complete"] = async (prompt, _signal, _route, revalidate) => {
    expect(prompt).toContain("Conference schedule");
    await beforeDispatch();
    if (!await revalidate?.()) throw new Error("Prompt authorization changed");
    return deliver();
  };
  const googleAskPolicy: BrainGoogleAskPolicy = {
    authority: { authorize: async () => allowed ? { allowed: true, googleOrigin: true } : { allowed: false } },
    resolve: async () => ({
      binding: {
        runtimeHandle: "runtime", executionGeneration: "generation", ownerId: OWNER, botId: "bot", taskId: "task",
        chatId: "chat", runId: "run", rootFingerprint: "fixture", route, accessSourceId: "owner_openai_key",
        capabilities: [], requestClass: "interactive",
      },
      identity: { endpoint: "https://fixture.invalid", api: route.api, modelId: route.modelId,
        harnessVersion: "fixture", credential: { kind: "api_key", fingerprint: "fixture", generation: null } },
    }),
  };
  const h = await createBrainHarness({ googleSources: sources, googleAskPolicy, watchVault: false, installApps: false, answer: {
    describe: async () => ({ available: true, label: "Allowed test route", allowsGoogleData: true }), complete,
  } });
  try {
    const source = await (await h.request("/sources/gmail/connect", { method: "POST" })).json();
    const consent = await h.request("/sources/gmail/consent", { method: "PUT", body: JSON.stringify({
      baseRevision: source.revision, scopes: { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false },
    }) });
    expect(consent.status).toBe(200);
    await h.brain.idle();
    const item = await h.db.selectFrom("brain_items").select("id").where("kind", "=", "email").executeTakeFirstOrThrow();
    const store = createGoogleProvenanceStore(h.db);
    const copy = await store.inspect(OWNER, "derived", brainCopyRef("item", item.id));
    expect(copy?.state).toBe("active");
    beforeDispatch = async () => {
      if (change === "pending purge") await store.queueCopies(OWNER, [copy!.id]);
      if (change === "older item version") await h.db.updateTable("brain_items").set({ content_hash: brainCopyHash("newer item") }).where("id", "=", item.id).execute();
      if (change === "new receipt revision") await store.record({
        ownerId: OWNER, kind: "derived", entityRef: copy!.entityRef, contentHash: copy!.contentHash,
        origins: copy!.origins, baseRevision: copy!.revision,
        retention: { choice: "until", deadline: copy!.retentionDeadline, decisionId: "consent-1" },
      });
      if (change === "revoked route") allowed = false;
    };
    const result = await (await h.request("/ask", { method: "POST", body: JSON.stringify({ question: "Conference" }) })).json();
    expect(result.status).toBe(change === "current" ? "answered" : "failed");
    expect(deliver).toHaveBeenCalledTimes(change === "current" ? 1 : 0);
  } finally { await h.close(); }
});
