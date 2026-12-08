import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { createBrainHarness, OWNER, type BrainHarness } from "../brain-test-support.js";
import type { BrainGoogleSourcesPort, BrainGoogleRead } from "../../../../packages/gateway/src/brain/sources/google.js";

const connectionId = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
const consentId = "17bf5ee3-21b8-4ac2-8c89-e18b770feba6";
const date = new Date();
const headers = [
  { name: "From", value: "Mia Park <mia@example.org>" },
  { name: "To", value: "me@example.org" },
  { name: "Subject", value: "Receipt for your subscription" },
];
const gmailHeaders = { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false };

function googleStub(read: BrainGoogleRead, currentConsent = () => consentId): BrainGoogleSourcesPort {
  return {
    resolve: async ({ ownerId, purpose }) => {
      expect(purpose).toBe("brain_personal_index");
      const consentId = currentConsent();
      return {
        connectionId, consentId, ownAddresses: ["me@example.org"], accessGranted: true, read,
        origin: { connectionId: googleContextOriginId(ownerId, connectionId, consentId), profileId: "test-profile", profileRevision: 1, purpose },
        // The slow/partial fixtures advance the worker clock up to ten minutes with a valid consent.
        retention: { choice: "until", deadline: new Date(Date.now() + 3_600_000).toISOString(), decisionId: "test-consent" },
      };
    },
    grant: async () => true,
    revoke: async () => undefined,
  };
}

describe("Brain source entry points", () => {
  let harness: BrainHarness;
  afterEach(async () => { await harness?.close(); });

  async function consent(kind: "gmail" | "calendar", scopes: object) {
    const connect = await harness.request(`/sources/${kind}/connect`, { method: "POST" });
    expect(connect.status).toBe(200);
    const source = await connect.json();
    return harness.request(`/sources/${kind}/consent`, {
      method: "PUT", body: JSON.stringify({ baseRevision: source.revision, scopes }),
    });
  }

  it("reports both sources as not connected when the reviewed purpose or account is missing", async () => {
    harness = await createBrainHarness({ watchVault: false });
    expect(await (await harness.request("/sources")).json()).toMatchObject({
      sources: [{ kind: "gmail", status: "not_connected" }, { kind: "calendar", status: "not_connected" }],
    });
    expect((await harness.request("/sources/gmail/connect", { method: "POST" })).status).toBe(200);
    expect((await harness.request("/sources/nonsense/status")).status).toBe(400);
    expect((await harness.request("/sources", { as: "another_owner" })).status).toBe(403);
  });

  it("requests only Gmail headers without body consent and feeds the local extractor", async () => {
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      if (request.method === "users.messages.list") return { messages: ["m1", "m2", "m3"].map((id) => ({ id })) };
      if (request.method === "users.messages.get") {
        expect(request.params.format).toBe("metadata");
        expect(request.params.fields).not.toMatch(/body|snippet|parts/i);
        return { id: request.params.id, labelIds: ["SENT"], internalDate: String(date.getTime()), payload: { headers: [
          { name: "To", value: headers[0]!.value }, { name: "From", value: "me@example.org" }, headers[2],
        ] }, snippet: "PRIVATE BODY" };
      }
      throw new Error(`Unexpected Google method ${request.method}`);
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("gmail", gmailHeaders)).status).toBe(200);
    await harness.brain.idle();
    expect(read).toHaveBeenCalledTimes(4);
    expect(await harness.db.selectFrom("brain_items").select(["body", "title"]).execute()).toEqual(Array(3).fill({ body: "", title: headers[2]!.value }));
    expect(await harness.db.selectFrom("brain_entities").select("kind").execute()).toContainEqual({ kind: "person" });
    expect(await (await harness.request("/sources/gmail/status")).json()).toMatchObject({ status: "complete", items: 3 });
  });

  it("keeps a bounded mail snippet without keeping MIME attachments", async () => {
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      if (request.method === "users.messages.list") return { messages: [{ id: "m1" }] };
      if (request.method !== "users.messages.get") throw new Error(`Unexpected Google method ${request.method}`);
      expect(request.params.format).toBe("full");
      return {
        id: "m1", internalDate: String(date.getTime()), payload: {
          headers, mimeType: "multipart/mixed",
          parts: [
            { mimeType: "text/plain", body: { data: Buffer.from("x".repeat(20_000)).toString("base64url") } },
            { mimeType: "text/plain", filename: "careful.txt", body: { data: Buffer.from("ATTACHMENT").toString("base64url") } },
          ],
        },
      };
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("gmail", { ...gmailHeaders, headers: false, receiptBodies: true })).status).toBe(200);
    await harness.brain.idle();
    const [item] = await harness.db.selectFrom("brain_items").select("body").execute();
    expect(item?.body).toBe("x".repeat(1_200));
  });

  it.each(["m1", "outside-headers"])("stores receipt %s when the source is at capacity", async (receiptId) => {
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      if (request.method === "users.messages.list") {
        return { messages: [{ id: request.params.q.includes("subject:receipt") ? receiptId : "new" }] };
      }
      if (request.method !== "users.messages.get") throw new Error("Unexpected Google method");
      return {
        id: request.params.id, internalDate: String(date.getTime()), payload: {
          headers, mimeType: "text/plain", body: { data: Buffer.from("Approved receipt").toString("base64url") },
        },
      };
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    const source = await (await harness.request("/sources/gmail/connect", { method: "POST" })).json();
    await sql`INSERT INTO brain_items (source_id, scope_id, external_id, kind, title, body, occurred_at, content_hash)
      SELECT ${source.id}::uuid, ${OWNER}, 'gmail:m' || n, 'email', 'Existing mail', '', now(), '' FROM generate_series(1, 3000) AS n`.execute(harness.db);
    await harness.db.updateTable("brain_sources").set({ item_count: 3000, google_consent_id: consentId })
      .where("id", "=", source.id).execute();
    expect((await harness.request("/sources/gmail/consent", {
      method: "PUT", body: JSON.stringify({ baseRevision: source.revision, scopes: { ...gmailHeaders, receiptBodies: true } }),
    })).status).toBe(200);
    await harness.brain.idle();
    const receipt = await harness.db.selectFrom("brain_items").select("body").where("external_id", "=", `gmail:${receiptId}`).executeTakeFirst();
    expect(receipt?.body).toBe("Approved receipt");
    expect(await (await harness.request("/sources/gmail/status")).json()).toMatchObject({ status: "partial", items: 3000 });
  });

  it("uses Gmail history with the exact string checkpoint on an unchanged headers grant", async () => {
    const historyId = "9007199254740993";
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      switch (request.method) {
        case "users.messages.list":
          return { messages: [{ id: "m1" }] };
        case "users.messages.get":
          expect(request.params.format).toBe("metadata");
          return { id: request.params.id, historyId, internalDate: String(date.getTime()), payload: { headers } };
        case "users.history.list":
          expect(request.params.startHistoryId).toBe(historyId);
          return { historyId: "9007199254740994", history: [{ messagesAdded: [{ message: { id: "m2" } }] }] };
        default:
          throw new Error(`Unexpected Google method ${request.method}`);
      }
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("gmail", gmailHeaders)).status).toBe(200);
    await harness.brain.idle();
    const source = await (await harness.request("/sources/gmail/status")).json();
    expect((await harness.request("/sources/gmail/consent", {
      method: "PUT", body: JSON.stringify({ baseRevision: source.revision, scopes: gmailHeaders }),
    })).status).toBe(200);
    await harness.brain.idle();
    expect(read.mock.calls.map(([call]) => call.method)).toEqual([
      "users.messages.list", "users.messages.get", "users.history.list", "users.messages.get",
    ]);
    expect(await (await harness.request("/sources/gmail/status")).json()).toMatchObject({ status: "complete", items: 2 });
  });

  it("keeps a replacement consent source when the old consent is purged", async () => {
    let activeConsent = consentId;
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      if (request.method === "users.messages.list") return { messages: [{ id: activeConsent === consentId ? "old" : "new" }] };
      if (request.method !== "users.messages.get") throw new Error("Unexpected Google method");
      return { id: request.params.id, internalDate: String(date.getTime()), payload: { headers } };
    });
    harness = await createBrainHarness({ googleSources: googleStub(read, () => activeConsent), watchVault: false });
    expect((await consent("gmail", gmailHeaders)).status).toBe(200);
    await harness.brain.idle();
    const first = await (await harness.request("/sources/gmail/status")).json();
    activeConsent = "543499ee-1da4-4c7b-8bad-edc17dd1eac9";
    expect((await harness.request("/sources/gmail/consent", {
      method: "PUT", body: JSON.stringify({ baseRevision: first.revision, scopes: { ...gmailHeaders, receiptBodies: true } }),
    })).status).toBe(200);
    await harness.brain.idle();
    await harness.brain.runtime!.sources!.purgeDelivery({
      commandId: "b6041f17-4661-42b8-880d-be82a29a4f6c", revision: 1, ownerId: OWNER, googleAccountId: connectionId,
      consentId, originId: googleContextOriginId(OWNER, connectionId, consentId),
    }, AbortSignal.timeout(10_000));
    const second = await (await harness.request("/sources/gmail/status")).json();
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ status: "complete", items: 1 });
    expect(await harness.db.selectFrom("brain_items").select("external_id").execute()).toEqual([{ external_id: "gmail:new" }]);
  });

  it("fetches frequent-contact bodies only after three sent messages to the same contact", async () => {
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      if (request.method === "users.messages.list") {
        if (request.params.q.includes("in:sent")) return { messages: ["one", "two", "three", "four", "five"].map((id) => ({ id })) };
        expect(request.params.q).toContain("from:mia@example.org");
        expect(request.params.q).not.toContain("lee@example.org");
        return { messages: [{ id: "incoming" }] };
      }
      if (request.method !== "users.messages.get") throw new Error(`Unexpected Google method ${request.method}`);
      if (request.params.id === "incoming") {
        expect(request.params.format).toBe("full");
        return { id: "incoming", internalDate: String(date.getTime()), payload: {
          headers, mimeType: "text/plain", body: { data: Buffer.from("Approved mail body").toString("base64url") },
        } };
      }
      expect(request.params.format).toBe("metadata");
      const recipient = ["four", "five"].includes(request.params.id) ? "lee@example.org" : "mia@example.org";
      return { id: request.params.id, internalDate: String(date.getTime()), labelIds: ["SENT"], payload: { headers: [
        { name: "From", value: "me@example.org" }, { name: "To", value: recipient },
      ] } };
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("gmail", { ...gmailHeaders, headers: false, frequentContactBodies: true })).status).toBe(200);
    await harness.brain.idle();
    expect(await harness.db.selectFrom("brain_items").select(["external_id", "body"]).execute()).toEqual([
      { external_id: "gmail:incoming", body: "Approved mail body" },
    ]);
  });

  it("reads Calendar dates and exposes generic provider failures", async () => {
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      if (request.method === "events.list") return {
        items: [
          { id: "event1", summary: "Mia's birthday", start: { date: "2026-12-10" } },
          ...["01", "08", "15"].map((day) => ({ id: `event${day}`, summary: "Book club", start: { date: `2026-12-${day}` } })),
        ],
      };
      throw new Error("private provider details");
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("calendar", { kind: "calendar", events: true })).status).toBe(200);
    await harness.brain.idle();
    expect(await harness.db.selectFrom("brain_entities").select("kind").execute()).toEqual(
      expect.arrayContaining([{ kind: "important_date" }, { kind: "recurring" }]),
    );
    expect((await consent("gmail", gmailHeaders)).status).toBe(200);
    await harness.brain.idle();
    expect(await (await harness.request("/sources/gmail/status")).json()).toMatchObject({ status: "failed", error: "unavailable" });
  });

  it("bounds an unresponsive provider call to ten seconds", async () => {
    const read = vi.fn<BrainGoogleRead>(async () => new Promise(() => undefined));
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("gmail", gmailHeaders)).status).toBe(200);
    await harness.brain.idle();
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0]?.[1].reason).toMatchObject({ name: "TimeoutError" });
    expect(await (await harness.request("/sources/gmail/status")).json()).toMatchObject({ status: "queued" });
  });

  it("retries a timed-out page from the last committed checkpoint after backoff", async () => {
    let now = new Date();
    const read = vi.fn<BrainGoogleRead>().mockResolvedValueOnce({
      items: [{ id: "event1", summary: "Mia's birthday", start: { date: "2026-12-10" } }], nextPageToken: "second-page",
    }).mockRejectedValueOnce(new DOMException("Provider timed out", "TimeoutError")).mockResolvedValueOnce({ items: [] });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false, sourceNow: () => now });
    expect((await consent("calendar", { kind: "calendar", events: true })).status).toBe(200);
    await harness.brain.idle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(await (await harness.request("/sources/calendar/status")).json()).toMatchObject({ status: "running", items: 1 });
    now = new Date(now.getTime() + 1_000);
    harness.brain.runtime!.sources!.wake();
    await harness.brain.idle();
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2]?.[0]).toMatchObject({ method: "events.list", params: { pageToken: "second-page" } });
    expect(await (await harness.request("/sources/calendar/status")).json()).toMatchObject({ status: "complete", items: 1 });
  });

  it("resumes frequent-contact discovery without delaying independent receipt reads", async () => {
    let now = new Date();
    let fail = true;
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      if (request.method === "users.messages.list") {
        return { messages: request.params.q.includes("in:sent") ? ["sent1", "sent2", "sent3"].map((id) => ({ id })) : [] };
      }
      if (request.method !== "users.messages.get") throw new Error("Unexpected Google method");
      if (request.params.id === "sent3" && fail) {
        fail = false;
        throw new DOMException("Provider timed out", "TimeoutError");
      }
      return { id: request.params.id, internalDate: String(date.getTime()), labelIds: ["SENT"], payload: { headers: [
        { name: "From", value: "me@example.org" }, { name: "To", value: "Mia <mia@example.org>" },
      ] } };
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false, sourceNow: () => now });
    expect((await consent("gmail", { ...gmailHeaders, receiptBodies: true, frequentContactBodies: true })).status).toBe(200);
    await harness.brain.idle();
    expect(read.mock.calls.some(([request]) => request.method === "users.messages.list" && request.params.q.includes("subject:receipt"))).toBe(true);
    now = new Date(now.getTime() + 1_000);
    harness.brain.runtime!.sources!.wake();
    await harness.brain.idle();
    const requests = read.mock.calls.map(([request]) => request);
    expect(requests.filter((request) => request.method === "users.messages.list" && request.params.q.includes("in:sent"))).toHaveLength(1);
    expect(requests.filter((request) => request.method === "users.messages.get" && request.params.id === "sent1")).toHaveLength(1);
    expect(requests.some((request) => request.method === "users.messages.list" && request.params.q.includes("from:mia@example.org"))).toBe(true);
  });

  it("publishes imported counts before the next provider page returns", async () => {
    let awaitSecondPage!: () => void;
    const secondPage = new Promise<void>((resolve) => { awaitSecondPage = resolve; });
    const read = vi.fn<BrainGoogleRead>().mockResolvedValueOnce({
      items: [{ id: "event1", summary: "Mia's birthday", start: { date: "2026-12-10" } }], nextPageToken: "second-page",
    }).mockImplementationOnce(async (_request, signal) => {
      awaitSecondPage();
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("calendar", { kind: "calendar", events: true })).status).toBe(200);
    await secondPage;
    const event = await harness.db.selectFrom("brain_events").select("payload").where("type", "=", "brain.source.status")
      .orderBy("seq", "desc").executeTakeFirst();
    expect(event?.payload).toMatchObject({ kind: "calendar", status: "running", items: 1 });
  });

  it.each([[90_000, "slow"], [600_000, "partial"]] as const)("keeps discoveries after %d ms without progress (%s)", async (elapsed, status) => {
    let now = new Date();
    const read = vi.fn<BrainGoogleRead>().mockResolvedValueOnce({
      items: [{ id: "event1", summary: "Mia's birthday", start: { date: "2026-12-10" } }], nextPageToken: "second-page",
    }).mockImplementationOnce(async () => {
      now = new Date(now.getTime() + elapsed);
      throw new DOMException("Deadline elapsed", "TimeoutError");
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false, sourceNow: () => now });
    expect((await consent("calendar", { kind: "calendar", events: true })).status).toBe(200);
    await harness.brain.idle();
    await vi.waitFor(async () => {
      expect(await (await harness.request("/sources/calendar/status")).json()).toMatchObject({ status, items: 1, discovered: 1 });
    }, { timeout: 3_000 });
  });

  it("aborts an in-flight call on Pause and restarts it on Resume", async () => {
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let signal: AbortSignal | undefined;
    const read = vi.fn<BrainGoogleRead>().mockImplementationOnce(async (_request, nextSignal) => {
      signal = nextSignal;
      entered();
      return new Promise(() => undefined);
    }).mockResolvedValue({ messages: [] });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("gmail", gmailHeaders)).status).toBe(200);
    await started;
    const settings = await (await harness.request("/settings")).json();
    const before = performance.now();
    const paused = await (await harness.request("/pause", {
      method: "POST", body: JSON.stringify({ baseRevision: settings.revision }),
    })).json();
    expect(performance.now() - before).toBeLessThan(2_000);
    expect(signal?.aborted).toBe(true);
    expect((await (await harness.request("/sources/gmail/status")).json()).status).toBe("paused");
    await harness.request("/resume", { method: "POST", body: JSON.stringify({ baseRevision: paused.revision }) });
    await harness.brain.idle();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
