import { access } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractSubscriptions } from "../../../packages/gateway/src/brain/extract/subscriptions.js";
import type { SourceDoc } from "../../../packages/gateway/src/brain/extract/types.js";
import { BrainEntityRepository } from "../../../packages/gateway/src/brain/entities/repository.js";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
let n = 0;
const receipts = (domain: string): SourceDoc[] => ["2026-10-03", "2026-11-03"].map((date) => ({
  itemId: `gmail:c${++n}`, kind: "email", direction: "received", from: { address: `billing@${domain}`, name: null }, to: [],
  subject: "Your receipt", date: `${date}T08:00:00.000Z`, snippet: "Total: €13.99",
}));
const exists = (path: string) => access(path).then(() => true, () => false);

async function start(h: BrainHarness) {
  return (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
}
async function toStage(h: BrainHarness, session: { id: string; revision: number; stage?: string }, stage: string) {
  const move = async (from: { id: string; revision: number }, to: string) =>
    (await (await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: from.id, baseRevision: from.revision, stage: to }) })).json()).session;
  // C5 is reached through the talk (C2), never straight from hello.
  return move(session.stage === "hello" && stage === "learned" ? await move(session, "life") : session, stage);
}
const reviewedOf = (entities: Array<{ id: string; revision: number }>) => entities.map((entity) => ({ id: entity.id, revision: entity.revision }));

describe("Codex P1-2: Looks right confirms only what the owner reviewed", () => {
  it("leaves candidates that were not reviewed, or changed since, as candidates", async () => {
    const h = await createBrainHarness({ answer: null });
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions([...receipts("netflix.com"), ...receipts("spotify.com")]));
      const seen = await repo.list(OWNER);
      const reviewed = reviewedOf(seen);
      // After the owner looked: one candidate changes (a rerun of extraction), one arrives.
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("spotify.com")));
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("hulu.com")));
      const learned = await toStage(h, await start(h), "learned");
      const res = await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision, reviewed }) });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.entities).toEqual({ person: 0, subscription: 1, important_date: 0, recurring: 0 });
      expect(body.unconfirmed).toBe(1);
      expect(body.session.stage).toBe("suggestions");
      const statuses = Object.fromEntries((await repo.list(OWNER)).map((entity) => [(entity.data as { name: string }).name, entity.status]));
      expect(statuses).toEqual({ Netflix: "confirmed", Spotify: "candidate", Hulu: "candidate" });
    } finally {
      await h.close();
    }
  });

  it("confirms nothing when no reviewed set is sent, and refuses an oversized or malformed one", async () => {
    const h = await createBrainHarness({ answer: null });
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("netflix.com")));
      const learned = await toStage(h, await start(h), "learned");
      const ref = { sessionId: learned.id, baseRevision: learned.revision };
      const tooMany = Array.from({ length: 2_001 }, () => ({ id: "00000000-0000-4000-8000-000000000001", revision: 1 }));
      expect((await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ ...ref, reviewed: tooMany }) })).status).toBe(400);
      expect((await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ ...ref, reviewed: [{ id: "nope", revision: 1 }] }) })).status).toBe(400);
      const res = await (await h.request("/onboarding/learned/confirm", { method: "POST", body: json(ref) })).json();
      expect(res.entities).toEqual({ person: 0, subscription: 0, important_date: 0, recurring: 0 });
      expect((await repo.list(OWNER))[0]!.status).toBe("candidate");
    } finally {
      await h.close();
    }
  });

  it("never confirms another owner's entity or a dismissed one named in the reviewed set", async () => {
    const h = await createBrainHarness({ answer: null });
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates("user_other", extractSubscriptions(receipts("netflix.com")));
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("spotify.com")));
      const [theirs] = await repo.list("user_other");
      const [mine] = await repo.list(OWNER);
      const dismissed = await repo.decide(OWNER, mine!.id, "dismiss", mine!.revision);
      const learned = await toStage(h, await start(h), "learned");
      const res = await (await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision, reviewed: reviewedOf([theirs!, dismissed]) }) })).json();
      expect(res.entities.subscription).toBe(0);
      expect((await repo.list("user_other"))[0]!.status).toBe("candidate");
      expect((await repo.list(OWNER))[0]!.status).toBe("dismissed");
    } finally {
      await h.close();
    }
  });
});

describe("Codex P1-2: GET /entities pages past 500", () => {
  it("walks every candidate with a cursor, in bounded pages", async () => {
    const h = await createBrainHarness({ answer: null });
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions(Array.from({ length: 7 }, (_, i) => receipts(`p${i}.example`)).flat()));
      const ids: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res = await h.request(`/entities?status=candidate&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
        expect(res.status).toBe(200);
        const page = await res.json() as { entities: Array<{ id: string }>; nextCursor: string | null };
        expect(page.entities.length).toBeLessThanOrEqual(3);
        ids.push(...page.entities.map((entity) => entity.id));
        cursor = page.nextCursor;
        pages++;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(new Set(ids).size).toBe(7);
      expect((await h.request("/entities?limit=501")).status).toBe(400);
      expect((await h.request("/entities?limit=0")).status).toBe(400);
      expect((await h.request("/entities?cursor=not-a-cursor")).status).toBe(400);
      // Without paging parameters the first page (up to 500) comes back, as before.
      expect((await (await h.request("/entities")).json()).entities.length).toBe(7);
    } finally {
      await h.close();
    }
  });
});

describe("Codex P1-1: a stale or wrong-stage Looks right changes nothing", () => {
  it("answers 409 without confirming or writing a person note when the revision is stale", async () => {
    const h = await createBrainHarness({ answer: null });
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("netflix.com")));
      const started = await start(h);
      const answered = (await (await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, text: "My wife Sara and I live in Lisbon." }) })).json()).session;
      const learned = await toStage(h, answered, "learned");
      const reviewed = reviewedOf(await repo.list(OWNER));
      const stale = await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision - 1, reviewed }) });
      expect(stale.status).toBe(409);
      expect((await repo.list(OWNER))[0]!.status).toBe("candidate");
      expect(await exists(join(h.home, "brain", "People", "Sara.md"))).toBe(false);
      expect((await (await h.request("/onboarding")).json()).session).toMatchObject({ stage: "learned", revision: learned.revision });
    } finally {
      await h.close();
    }
  });

  it("answers 409 and confirms nothing when the session is not at the learned stage", async () => {
    const h = await createBrainHarness({ answer: null });
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("netflix.com")));
      const started = await start(h);
      const reviewed = reviewedOf(await repo.list(OWNER));
      const wrong = await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, reviewed }) });
      expect(wrong.status).toBe(409);
      expect((await repo.list(OWNER))[0]!.status).toBe("candidate");
      expect((await (await h.request("/onboarding")).json()).session).toMatchObject({ stage: "hello", revision: started.revision });
    } finally {
      await h.close();
    }
  });
});
