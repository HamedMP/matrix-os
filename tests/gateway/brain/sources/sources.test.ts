import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrainHarness, type BrainHarness } from "../brain-test-support.js";
import type { BrainGoogleSourcesPort, BrainGoogleRead } from "../../../../packages/gateway/src/brain/sources/google.js";

const connectionId = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
const date = new Date();
const headers = [
  { name: "From", value: "Mia Park <mia@example.org>" },
  { name: "To", value: "me@example.org" },
  { name: "Subject", value: "Receipt for your subscription" },
];
const gmailHeaders = { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false };

function googleStub(read: BrainGoogleRead): BrainGoogleSourcesPort {
  return {
    resolve: async ({ purpose }) => {
      expect(purpose).toBe("brain_personal_index");
      return { connectionId, ownAddresses: ["me@example.org"], accessGranted: true, read };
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

  it("reads Calendar dates and exposes generic provider failures", async () => {
    const read = vi.fn<BrainGoogleRead>(async (request) => {
      if (request.method === "events.list") return {
        items: [{ id: "event1", summary: "Mia's birthday", start: { date: "2026-12-10" } }],
      };
      throw new Error("private provider details");
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false });
    expect((await consent("calendar", { kind: "calendar", events: true })).status).toBe(200);
    await harness.brain.idle();
    expect(await harness.db.selectFrom("brain_entities").select("kind").execute()).toContainEqual({ kind: "important_date" });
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
    expect(await (await harness.request("/sources/gmail/status")).json()).toMatchObject({ status: "failed", error: "timeout" });
  });

  it("keeps collected Calendar discoveries when the analysis phase expires", async () => {
    let now = new Date();
    const read = vi.fn<BrainGoogleRead>().mockResolvedValueOnce({
      items: [{ id: "event1", summary: "Mia's birthday", start: { date: "2026-12-10" } }], nextPageToken: "second-page",
    }).mockImplementationOnce(async () => {
      now = new Date(now.getTime() + 10 * 60_000);
      throw new DOMException("Deadline elapsed", "TimeoutError");
    });
    harness = await createBrainHarness({ googleSources: googleStub(read), watchVault: false, sourceNow: () => now });
    expect((await consent("calendar", { kind: "calendar", events: true })).status).toBe(200);
    await harness.brain.idle();
    await vi.waitFor(async () => {
      expect(await (await harness.request("/sources/calendar/status")).json()).toMatchObject({ status: "partial", items: 1, discovered: 1 });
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
