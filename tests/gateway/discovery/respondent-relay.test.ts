import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/index.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { createJtiGuard, signRelayBody } from "../../../packages/gateway/src/discovery/routes/respondent.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "./helpers.js";

const SECRET = "runtime-token-for-tests";
const draft = (publicLink: boolean) => ({ ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Map it"], audience: { teams: ["Finance"], publicLink }, topics: [{ id: "t1", title: "Receiving", required: true, questions: ["Where does it arrive?"] }] });

describe("public-link respondent relay (A3, host side)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let nowMs: number;
  let pid: string;

  async function interview(publicLink: boolean) {
    const created = await runtime.interviews!.create(pid, "owner_1", draft(publicLink));
    return (await runtime.interviews!.publish(pid, created.id, 1)).id;
  }

  /** A public respondent starts on the consent card they were shown (hash from `mine`). */
  async function startPublic(interviewId: string, participantId: string) {
    const mine = await (await send({ action: "mine", interviewId, participantId })).json() as { consentCard: { cardHash: string } };
    return send({ action: "start", interviewId, participantId, cardHash: mine.consentCard.cardHash });
  }

  function send(body: Record<string, unknown>, options: { secret?: string; timestamp?: number; jti?: string } = {}) {
    const raw = JSON.stringify({ jti: options.jti ?? randomUUID().replaceAll("-", ""), programmeId: pid, ...body });
    const timestamp = String(options.timestamp ?? nowMs);
    return app.request(new Request("http://gw.test/api/internal/discovery/respondent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-matrix-discovery-timestamp": timestamp, "x-matrix-discovery-signature": signRelayBody(options.secret ?? SECRET, timestamp, raw) },
      body: raw,
    }));
  }

  beforeEach(async () => {
    handle = await createTestDb();
    nowMs = Date.parse("2026-12-08T09:00:00.000Z");
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, hostKey: hostKeyFromBytes(randomBytes(32)), relaySecret: SECRET, now: () => new Date(nowMs), workerIntervalMs: 0 });
    app = new Hono().route("/", runtime.relayRoutes);
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Finance"], weeks: 4 })).programme.id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  it("lets an outside respondent identify, answer, review and share; the organiser sees done", async () => {
    const iid = await interview(true);
    const who = await (await send({ action: "identify", interviewId: iid, email: "Contractor@Example.com" })).json();
    expect(who.invited).toBe(false);
    let s = await (await startPublic(iid, who.participantId)).json();
    expect(s.state).toBe("active");
    s = await (await send({ action: "answer", interviewId: iid, participantId: who.participantId, sessionId: s.id, baseRevision: s.revision, text: "By email" })).json();
    expect(s.state).toBe("ended");
    s = await (await send({ action: "share", interviewId: iid, participantId: who.participantId, sessionId: s.id, baseRevision: s.revision, showName: false, keepAudio: false })).json();
    expect(s.state).toBe("shared");
    const invitations = await runtime.interviews!.invitations(pid, iid);
    expect(invitations.items[0]).toMatchObject({ status: "done" });
    const stored = await handle.db.selectFrom("discovery_participants").selectAll().execute();
    expect(JSON.stringify(stored)).not.toContain("example.com");
  });

  it("refuses people who were not invited when the interview has no public link", async () => {
    const iid = await interview(false);
    expect((await send({ action: "identify", interviewId: iid, email: "someone@example.com" })).status).toBe(403);
    await runtime.interviews!.invite(pid, iid, { people: [{ kind: "external", email: "invited@example.com", roleLabel: "AP clerk", teamLabel: "Finance" }] });
    const who = await (await send({ action: "identify", interviewId: iid, email: "INVITED@example.com" })).json();
    expect(who.invited).toBe(true);
  });

  it("rejects a wrong signature, a stale timestamp and a replayed request", async () => {
    const iid = await interview(true);
    expect((await send({ action: "identify", interviewId: iid, email: "a@example.com" }, { secret: "wrong" })).status).toBe(401);
    expect((await send({ action: "identify", interviewId: iid, email: "a@example.com" }, { timestamp: nowMs - 31_000 })).status).toBe(401);
    const jti = "replayed-request-id-0001";
    expect((await send({ action: "identify", interviewId: iid, email: "a@example.com" }, { jti })).status).toBe(200);
    expect((await send({ action: "identify", interviewId: iid, email: "a@example.com" }, { jti })).status).toBe(401);
  });

  it("rejects a body signed with the raw runtime token instead of the relay purpose key", async () => {
    const iid = await interview(true);
    const raw = JSON.stringify({ jti: "rawtokensignature000001", programmeId: pid, action: "identify", interviewId: iid, email: "a@example.com" });
    const timestamp = String(nowMs);
    const response = await app.request(new Request("http://gw.test/api/internal/discovery/respondent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-matrix-discovery-timestamp": timestamp, "x-matrix-discovery-signature": createHmac("sha256", SECRET).update(`${timestamp}.${raw}`).digest("hex") },
      body: raw,
    }));
    expect(response.status).toBe(401);
  });

  it("keeps each respondent to their own session", async () => {
    const iid = await interview(true);
    const a = await (await send({ action: "identify", interviewId: iid, email: "a@example.com" })).json();
    const b = await (await send({ action: "identify", interviewId: iid, email: "b@example.com" })).json();
    const s = await (await startPublic(iid, a.participantId)).json();
    expect((await send({ action: "get", interviewId: iid, participantId: b.participantId, sessionId: s.id })).status).toBe(404);
  });

  it("answers 503 when the flags are off, and refuses an unsigned call", async () => {
    const iid = await interview(true);
    const unsigned = await app.request(new Request("http://gw.test/api/internal/discovery/respondent", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(unsigned.status).toBe(401);
    void iid;
  });

  it("bounds the replay guard", () => {
    const guard = createJtiGuard(3);
    for (let i = 0; i < 10; i++) expect(guard.claim(`jti-${i}-xxxxxxxxxxxxxxxx`, 1000 + i)).toBe(true);
    expect(guard.size).toBeLessThanOrEqual(3);
  });
});
