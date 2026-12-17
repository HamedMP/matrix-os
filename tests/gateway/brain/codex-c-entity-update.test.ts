import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { BrainEntityUpdateSchema } from "../../../packages/contracts/src/brain/entities.js";
import { extractPeople } from "../../../packages/gateway/src/brain/extract/people.js";
import { extractSubscriptions } from "../../../packages/gateway/src/brain/extract/subscriptions.js";
import type { SourceDoc } from "../../../packages/gateway/src/brain/extract/types.js";
import { BrainEntityRepository } from "../../../packages/gateway/src/brain/entities/repository.js";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
let n = 0;
const receipts = (domain: string): SourceDoc[] => ["2026-10-03", "2026-11-03"].map((date) => ({
  itemId: `gmail:u${++n}`, kind: "email", direction: "received", from: { address: `billing@${domain}`, name: null }, to: [],
  subject: "Your receipt", date: `${date}T08:00:00.000Z`, snippet: "Total: €13.99",
}));
const sent = (to: string, name: string, date: string): SourceDoc => ({
  itemId: `gmail:u${++n}`, kind: "email", direction: "sent", from: { address: "me@example.com", name: "Me" }, to: [{ address: to, name }],
  subject: "Hi", date: `${date}T08:00:00.000Z`, snippet: "",
});
const patch = (h: BrainHarness, id: string, body: unknown) => h.request(`/entities/${id}`, { method: "PATCH", body: json(body) });

describe("Codex P1-15: PATCH /entities/:id takes a per-kind request", () => {
  it("validates kind and data at the route boundary and refuses a kind that is not the row's", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("netflix.com")));
      const [entity] = await repo.list(OWNER);
      const data = { ...entity!.data, name: "Netflix Premium" };
      // No kind: the old generic record shape is refused.
      expect((await patch(h, entity!.id, { data, baseRevision: entity!.revision })).status).toBe(400);
      // A known kind that is not this row's kind, with data valid for that kind.
      const asPerson = await patch(h, entity!.id, { kind: "person", data: { name: "Net Flix", email: null, relation: null, sentCount: 1 }, baseRevision: entity!.revision });
      expect(asPerson.status).toBe(400);
      // Data that does not fit the named kind.
      expect((await patch(h, entity!.id, { kind: "subscription", data: { name: "Net Flix", email: null, relation: null, sentCount: 1 }, baseRevision: entity!.revision })).status).toBe(400);
      expect((await patch(h, entity!.id, { kind: "nope", data, baseRevision: entity!.revision })).status).toBe(400);
      expect((await repo.list(OWNER))[0]).toMatchObject({ kind: "subscription", revision: entity!.revision, data: { name: "Netflix" } });
      const ok = await patch(h, entity!.id, { kind: "subscription", data, baseRevision: entity!.revision });
      expect(ok.status).toBe(200);
      expect((await ok.json()).entity).toMatchObject({ kind: "subscription", data: { name: "Netflix Premium" }, revision: entity!.revision + 1 });
    } finally {
      await h.close();
    }
  });

  it("is a discriminated union over the four kinds", () => {
    expect(BrainEntityUpdateSchema.safeParse({ kind: "important_date", data: { label: "Mia's birthday", person: "Mia", kind: "birthday", month: 3, day: 14, year: null }, baseRevision: 1 }).success).toBe(true);
    expect(BrainEntityUpdateSchema.safeParse({ kind: "important_date", data: { label: "Mia's birthday", person: "Mia", kind: "birthday", month: 13, day: 14, year: null }, baseRevision: 1 }).success).toBe(false);
    expect(BrainEntityUpdateSchema.safeParse({ kind: "recurring", data: { anything: true }, baseRevision: 1 }).success).toBe(false);
  });
});

describe("Codex P1-12: a confirmed person or subscription stays correctable while Brain holds the only copy", () => {
  it("corrects a confirmed subscription when no app row was made, and the totals follow", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("netflix.com")));
      const [entity] = await repo.list(OWNER);
      const confirmed = await repo.decide(OWNER, entity!.id, "confirm", entity!.revision);
      const res = await patch(h, entity!.id, { kind: "subscription", data: { ...confirmed.data, amountMinor: 1799 }, baseRevision: confirmed.revision });
      expect(res.status).toBe(200);
      expect((await res.json()).entity).toMatchObject({ status: "confirmed", data: { amountMinor: 1799 } });
      expect((await (await h.request("/entities/subscription-totals")).json()).totals).toEqual([{ currency: "EUR", monthlyMinor: 1799, yearlyMinor: 1799 * 12 }]);
    } finally {
      await h.close();
    }
  });

  it("corrects a confirmed person when the People app has no table", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractPeople([1, 2, 3].map((m) => sent("sam@friends.org", "Sam Lee", `2026-0${m}-02`))));
      const [entity] = await repo.list(OWNER);
      const confirmed = await repo.decide(OWNER, entity!.id, "confirm", entity!.revision);
      const res = await patch(h, entity!.id, { kind: "person", data: { ...confirmed.data, relation: "friend" }, baseRevision: confirmed.revision });
      expect(res.status).toBe(200);
      expect((await res.json()).entity).toMatchObject({ status: "confirmed", data: { relation: "friend" } });
    } finally {
      await h.close();
    }
  });

  it("refuses the correction when the app holds the copy", async () => {
    const h = await createBrainHarness();
    try {
      await sql.raw(`CREATE SCHEMA IF NOT EXISTS "brain-subscriptions"`).execute(h.db);
      await sql.raw(`CREATE TABLE "brain-subscriptions".subscriptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, amount_minor integer, currency text)`).execute(h.db);
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions(receipts("netflix.com")));
      const [entity] = await repo.list(OWNER);
      const confirmed = await repo.decide(OWNER, entity!.id, "confirm", entity!.revision);
      expect(Number((await sql<{ n: number }>`SELECT count(*) AS n FROM "brain-subscriptions".subscriptions`.execute(h.db)).rows[0]!.n)).toBe(1);
      const res = await patch(h, entity!.id, { kind: "subscription", data: { ...confirmed.data, amountMinor: 1 }, baseRevision: confirmed.revision });
      expect(res.status).toBe(400);
      expect((await repo.list(OWNER))[0]).toMatchObject({ revision: confirmed.revision, data: { amountMinor: 1399 } });
    } finally {
      await h.close();
    }
  });
});
