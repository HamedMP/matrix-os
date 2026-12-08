import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BrainEntitySchema } from "../../../packages/contracts/src/brain/entities.js";
import { extractSubscriptions } from "../../../packages/gateway/src/brain/extract/subscriptions.js";
import { extractPeople } from "../../../packages/gateway/src/brain/extract/people.js";
import type { SourceDoc } from "../../../packages/gateway/src/brain/extract/types.js";
import { BrainEntityRepository } from "../../../packages/gateway/src/brain/entities/repository.js";
import { createBrainHarness, OWNER } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
/** What the owner reviewed on C5: every candidate, page by page, at the revision shown. */
async function reviewedCandidates(repo: BrainEntityRepository): Promise<Array<{ id: string; revision: number }>> {
  const reviewed: Array<{ id: string; revision: number }> = [];
  let cursor: string | undefined;
  do {
    const page = await repo.listPage(OWNER, { status: "candidate", cursor });
    reviewed.push(...page.entities.map((entity) => ({ id: entity.id, revision: entity.revision })));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return reviewed;
}
let n = 0;
const receipt = (domain: string, date: string, amount: string): SourceDoc => ({
  itemId: `gmail:${++n}`, kind: "email", direction: "received", from: { address: `billing@${domain}`, name: null }, to: [],
  subject: "Your receipt", date: `${date}T08:00:00.000Z`, snippet: `Total: ${amount}`,
});
const sent = (to: string, name: string, date: string): SourceDoc => ({
  itemId: `gmail:${++n}`, kind: "email", direction: "sent", from: { address: "me@example.com", name: "Me" }, to: [{ address: to, name }],
  subject: "Hi", date: `${date}T08:00:00.000Z`, snippet: "",
});

describe("brain entities (7B-L2)", () => {
  it("stores candidates once per key, confirms with a revision check, and totals per currency", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      const subs = extractSubscriptions([
        receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99"),
        receipt("spotify.com", "2026-10-14", "$11.99"), receipt("spotify.com", "2026-11-14", "$11.99"),
      ]);
      expect(await repo.upsertCandidates(OWNER, subs)).toBe(2);
      expect(await repo.upsertCandidates(OWNER, subs)).toBe(0);
      const listed = await (await h.request("/entities?kind=subscription")).json();
      expect(listed.entities).toHaveLength(2);
      for (const entity of listed.entities) expect(BrainEntitySchema.parse(entity).status).toBe("candidate");
      const netflix = listed.entities.find((e: { data: { name: string } }) => e.data.name === "Netflix");
      const confirmed = await (await h.request(`/entities/${netflix.id}/confirm`, { method: "POST", body: json({ baseRevision: netflix.revision }) })).json();
      expect(confirmed.entity).toMatchObject({ status: "confirmed", revision: netflix.revision + 1 });
      const stale = await h.request(`/entities/${netflix.id}/dismiss`, { method: "POST", body: json({ baseRevision: netflix.revision }) });
      expect(stale.status).toBe(409);
      expect((await stale.json()).current.status).toBe("confirmed");
      const spotify = listed.entities.find((e: { data: { name: string } }) => e.data.name === "Spotify");
      await h.request(`/entities/${spotify.id}/confirm`, { method: "POST", body: json({ baseRevision: spotify.revision }) });
      expect((await (await h.request("/entities/subscription-totals")).json()).totals).toEqual([
        { currency: "EUR", monthlyMinor: 1399, yearlyMinor: 16788 },
        { currency: "USD", monthlyMinor: 1199, yearlyMinor: 14388 },
      ]);
    } finally {
      await h.close();
    }
  });

  it("never revives a dismissed entity or overwrites a confirmed one on a rerun", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      const first = extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]);
      await repo.upsertCandidates(OWNER, first);
      const [entity] = await repo.list(OWNER);
      await repo.decide(OWNER, entity!.id, "dismiss", entity!.revision);
      const rerun = extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99"), receipt("netflix.com", "2026-12-03", "€15.99")]);
      expect(await repo.upsertCandidates(OWNER, rerun)).toBe(0);
      expect((await repo.list(OWNER))[0]).toMatchObject({ status: "dismissed", revision: entity!.revision + 1 });
    } finally {
      await h.close();
    }
  });

  it("confirming a person creates their note once and keeps a note they already wrote", async () => {
    const h = await createBrainHarness();
    try {
      await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/Seed.md", content: "seed", baseEtag: null }) });
      const docs = [1, 2, 3].flatMap((m) => [sent("sam@friends.org", "Sam Lee", `2026-0${m}-02`), sent("mia@family.net", "Mia Park", `2026-0${m}-05`)]);
      await mkdir(join(h.home, "brain/People"), { recursive: true });
      await writeFile(join(h.home, "brain/People/Mia Park.md"), "# Mia\nMine.\n");
      const listedBefore = await (await h.request("/entities?kind=person")).json();
      expect(listedBefore.entities).toEqual([]);
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractPeople(docs));
      const listed = await (await h.request("/entities?kind=person&status=candidate")).json();
      expect(listed.entities.map((e: { data: { name: string } }) => e.data.name).sort()).toEqual(["Mia Park", "Sam Lee"]);
      await expect(readFile(join(h.home, "brain/People/Sam Lee.md"), "utf8")).rejects.toThrow();
      for (const entity of listed.entities) {
        await h.request(`/entities/${entity.id}/confirm`, { method: "POST", body: json({ baseRevision: entity.revision }) });
      }
      expect(await readFile(join(h.home, "brain/People/Sam Lee.md"), "utf8")).toContain("<!-- matrix:derived source=brain -->");
      expect(await readFile(join(h.home, "brain/People/Mia Park.md"), "utf8")).toBe("# Mia\nMine.\n");
    } finally {
      await h.close();
    }
  });

  it("rejects bad ids and filters at the boundary, and answers 404 for another owner's entity", async () => {
    const h = await createBrainHarness();
    try {
      expect((await h.request("/entities?kind=planet")).status).toBe(400);
      expect((await h.request("/entities/not-a-uuid/confirm", { method: "POST", body: json({ baseRevision: 1 }) })).status).toBe(400);
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates("someone-else", extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      const [theirs] = await repo.list("someone-else");
      expect((await h.request(`/entities/${theirs!.id}/confirm`, { method: "POST", body: json({ baseRevision: 1 }) })).status).toBe(404);
      expect((await (await h.request("/entities")).json()).entities).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("confirmed entities reach the personal apps (A-1, A-2)", () => {
  it("adds a confirmed subscription to Subscriptions once, and a confirmed person to People once", async () => {
    const { sql } = await import("kysely");
    const h = await createBrainHarness();
    try {
      await sql.raw(`CREATE SCHEMA IF NOT EXISTS "brain-subscriptions"`).execute(h.db);
      await sql.raw(`CREATE TABLE "brain-subscriptions".subscriptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, amount_minor integer, currency text, cadence text, renews_on text, remind_days_before integer, cancel_url text, used_on text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now())`).execute(h.db);
      await sql.raw(`CREATE SCHEMA IF NOT EXISTS "brain-people"`).execute(h.db);
      await sql.raw(`CREATE TABLE "brain-people".people (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, relation text, notes text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now())`).execute(h.db);
      const { runBrainExtraction } = await import("../../../packages/gateway/src/brain/extract/runner.js");
      const docs = [
        receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99"),
        ...[1, 2, 3].map((m) => sent("sam@friends.org", "Sam Lee", `2026-0${m}-02`)),
      ];
      const repo = new BrainEntityRepository(h.db, null);
      expect(await runBrainExtraction(repo, OWNER, docs, { ownAddresses: ["me@example.com"] })).toEqual({ subscription: 1, person: 1, important_date: 0, recurring: 0, stored: 2 });
      for (const entity of await repo.list(OWNER)) await repo.decide(OWNER, entity.id, "confirm", entity.revision);
      const subs = await sql<{ name: string; amount_minor: number; currency: string; cadence: string; renews_on: string; used_on: string | null }>`SELECT name, amount_minor, currency, cadence, renews_on, used_on FROM "brain-subscriptions".subscriptions`.execute(h.db);
      expect(subs.rows).toEqual([{ name: "Netflix", amount_minor: 1399, currency: "EUR", cadence: "monthly", renews_on: "2026-12-03", used_on: null }]);
      const people = await sql<{ name: string }>`SELECT name FROM "brain-people".people`.execute(h.db);
      expect(people.rows).toEqual([{ name: "Sam Lee" }]);
      // Re-confirming after a dismiss/candidate cycle never duplicates an app row.
      await sql`INSERT INTO "brain-subscriptions".subscriptions (name) VALUES ('Spotify')`.execute(h.db);
      await runBrainExtraction(repo, OWNER, [receipt("spotify.com", "2026-10-14", "$11.99"), receipt("spotify.com", "2026-11-14", "$11.99")], {});
      const spotify = (await repo.list(OWNER, { kind: "subscription", status: "candidate" }))[0]!;
      await repo.decide(OWNER, spotify.id, "confirm", spotify.revision);
      expect(Number((await sql<{ n: string | number }>`SELECT count(*) AS n FROM "brain-subscriptions".subscriptions WHERE lower(name) = 'spotify'`.execute(h.db)).rows[0]!.n)).toBe(1);
    } finally {
      await h.close();
    }
  });

  it("confirms without an app table (the app is not installed)", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      const [entity] = await repo.list(OWNER);
      expect((await repo.decide(OWNER, entity!.id, "confirm", entity!.revision)).status).toBe("confirmed");
    } finally {
      await h.close();
    }
  });
});

describe("owner corrections to a candidate (C5 editable groups)", () => {
  it("updates a candidate's data with a revision check, validating it per kind", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      const [entity] = await repo.list(OWNER);
      const data = { ...entity!.data, name: "Netflix Premium", amountMinor: 1799 };
      const updated = await h.request(`/entities/${entity!.id}`, { method: "PATCH", body: json({ kind: "subscription", data, baseRevision: entity!.revision }) });
      expect(updated.status).toBe(200);
      expect((await updated.json()).entity).toMatchObject({ status: "candidate", revision: entity!.revision + 1, data: { name: "Netflix Premium", amountMinor: 1799 } });
      const stale = await h.request(`/entities/${entity!.id}`, { method: "PATCH", body: json({ kind: "subscription", data, baseRevision: entity!.revision }) });
      expect(stale.status).toBe(409);
      const bad = await h.request(`/entities/${entity!.id}`, { method: "PATCH", body: json({ kind: "subscription", data: { name: "" }, baseRevision: entity!.revision + 1 }) });
      expect(bad.status).toBe(400);
      // A rerun of extraction never overwrites the owner's correction, even before it is confirmed.
      await repo.upsertCandidates(OWNER, extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99"), receipt("netflix.com", "2026-12-03", "€13.99")]));
      expect((await repo.list(OWNER))[0]!.data).toMatchObject({ name: "Netflix Premium", amountMinor: 1799 });
      // ...and not after it is confirmed either.
      const current = (await repo.list(OWNER))[0]!;
      await h.request(`/entities/${current.id}/confirm`, { method: "POST", body: json({ baseRevision: current.revision }) });
      await repo.upsertCandidates(OWNER, extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      expect((await repo.list(OWNER))[0]!.data).toMatchObject({ name: "Netflix Premium" });
    } finally {
      await h.close();
    }
  });
});

describe("Looks right confirms what Brain learned (O-4)", () => {
  it("confirms every remaining candidate in one step, skipping dismissed ones, and reports counts", async () => {
    const h = await createBrainHarness();
    try {
      await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/Seed.md", content: "seed", baseEtag: null }) });
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, [
        ...extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99"), receipt("spotify.com", "2026-10-14", "$11.99"), receipt("spotify.com", "2026-11-14", "$11.99")]),
        ...extractPeople([1, 2, 3].map((m) => sent("sam@friends.org", "Sam Lee", `2026-0${m}-02`))),
      ]);
      const spotify = (await repo.list(OWNER)).find((e) => e.kind === "subscription" && e.data.name === "Spotify")!;
      await h.request(`/entities/${spotify.id}/dismiss`, { method: "POST", body: json({ baseRevision: spotify.revision }) });
      const started = (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
      const learned = (await (await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, stage: "learned" }) })).json()).session;
      const confirmed = await (await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision, reviewed: await reviewedCandidates(repo) }) })).json();
      expect(confirmed.entities).toEqual({ person: 1, subscription: 1, important_date: 0, recurring: 0 });
      const statuses = Object.fromEntries((await repo.list(OWNER)).map((e) => [e.kind === "person" ? e.data.name : (e.data as { name: string }).name, e.status]));
      expect(statuses).toEqual({ Netflix: "confirmed", Spotify: "dismissed", "Sam Lee": "confirmed" });
      expect(await readFile(join(h.home, "brain/People/Sam Lee.md"), "utf8")).toContain("matrix:derived source=brain");
    } finally {
      await h.close();
    }
  });
});

describe("brain.entity.changed events", () => {
  it("publishes counts and kinds only when entities are learned, confirmed, dismissed or corrected", async () => {
    const h = await createBrainHarness();
    try {
      const repo = h.brain.runtime!.entities!;
      await repo.upsertCandidates(OWNER, extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      const [entity] = await repo.list(OWNER);
      await h.request(`/entities/${entity!.id}/confirm`, { method: "POST", body: json({ baseRevision: entity!.revision }) });
      const rows = await h.db.selectFrom("brain_events").select(["type", "payload"]).where("type", "=", "brain.entity.changed").orderBy("seq").execute();
      const payloads = rows.map((row) => (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload));
      expect(payloads).toEqual([
        { kind: "subscription", change: "learned", count: 1 },
        { kind: "subscription", change: "confirmed", count: 1 },
      ]);
    } finally {
      await h.close();
    }
  });
});

describe("Looks right is bounded per call (no confirmed row without its side effects)", () => {
  it("confirms at most one batch per call and leaves the rest as candidates", async () => {
    const h = await createBrainHarness();
    try {
      const { BrainEntityRepository: Repo, CONFIRM_BATCH } = await import("../../../packages/gateway/src/brain/entities/repository.js");
      const repo = new Repo(h.db, null);
      const docs = Array.from({ length: CONFIRM_BATCH + 5 }, (_, i) => [receipt(`s${i}.example`, "2026-10-03", "€1.00"), receipt(`s${i}.example`, "2026-11-03", "€1.00")]).flat();
      await repo.upsertCandidates(OWNER, extractSubscriptions(docs));
      const first = await repo.confirmCandidates(OWNER);
      expect(first.subscription).toBe(CONFIRM_BATCH);
      expect((await repo.list(OWNER, { status: "candidate" })).length).toBe(5);
      expect((await repo.confirmCandidates(OWNER)).subscription).toBe(5);
    } finally {
      await h.close();
    }
  }, 60_000);
});

describe("Greptile #4207 store and route fixes", () => {
  async function toLearned(h: Awaited<ReturnType<typeof createBrainHarness>>) {
    const started = (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
    return (await (await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, stage: "learned" }) })).json()).session;
  }

  it("Looks right leaves entities alone while brain_personal_apps is off", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      h.flags.off.add("brain_personal_apps");
      const learned = await toLearned(h);
      const res = await (await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision, reviewed: await reviewedCandidates(repo) }) })).json();
      expect(res.entities).toBeNull();
      expect((await repo.list(OWNER))[0]!.status).toBe("candidate");
    } finally {
      await h.close();
    }
  });

  it("a retried Looks right succeeds after a stale first attempt", async () => {
    const h = await createBrainHarness();
    try {
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      const learned = await toLearned(h);
      const stale = await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision - 1, reviewed: await reviewedCandidates(repo) }) });
      expect(stale.status).toBe(409);
      // One transaction: the stale attempt changed nothing.
      expect((await repo.list(OWNER))[0]!.status).toBe("candidate");
      const retry = await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision, reviewed: await reviewedCandidates(repo) }) });
      expect(retry.status).toBe(200);
      expect((await repo.list(OWNER))[0]!.status).toBe("confirmed");
    } finally {
      await h.close();
    }
  });

  it("refuses to correct a confirmed entity (its copy lives in the app now)", async () => {
    const { sql } = await import("kysely");
    const h = await createBrainHarness();
    try {
      await sql.raw(`CREATE SCHEMA IF NOT EXISTS "brain-subscriptions"`).execute(h.db);
      await sql.raw(`CREATE TABLE "brain-subscriptions".subscriptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text)`).execute(h.db);
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      const [entity] = await repo.list(OWNER);
      const confirmed = await repo.decide(OWNER, entity!.id, "confirm", entity!.revision);
      const res = await h.request(`/entities/${entity!.id}`, { method: "PATCH", body: json({ kind: "subscription", data: { ...confirmed.data, amountMinor: 1 }, baseRevision: confirmed.revision }) });
      expect(res.status).toBe(400);
    } finally {
      await h.close();
    }
  });
});

describe("Greptile #4207 second review: confirm and correct", () => {
  it("Looks right confirms every batch before moving on", async () => {
    const h = await createBrainHarness();
    try {
      const { CONFIRM_BATCH } = await import("../../../packages/gateway/src/brain/entities/repository.js");
      const repo = new BrainEntityRepository(h.db, null);
      const docs = Array.from({ length: CONFIRM_BATCH + 3 }, (_, i) => [receipt(`t${i}.example`, "2026-10-03", "€1.00"), receipt(`t${i}.example`, "2026-11-03", "€1.00")]).flat();
      await repo.upsertCandidates(OWNER, extractSubscriptions(docs));
      const started = (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
      const learned = (await (await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, stage: "learned" }) })).json()).session;
      const res = await (await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision, reviewed: await reviewedCandidates(repo) }) })).json();
      expect(res.entities.subscription).toBe(CONFIRM_BATCH + 3);
      expect((await repo.list(OWNER, { status: "candidate" }))).toEqual([]);
    } finally {
      await h.close();
    }
  }, 120_000);

  it("still corrects a confirmed date (it has no app copy)", async () => {
    const h = await createBrainHarness();
    try {
      const { extractImportantDates } = await import("../../../packages/gateway/src/brain/extract/dates.js");
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates(OWNER, extractImportantDates([{ itemId: "c:1", kind: "calendar", direction: "received", from: { address: "me@example.com", name: null }, to: [], subject: "Mia's birthday", date: "2026-03-14T00:00:00.000Z", snippet: "" }]));
      const [entity] = await repo.list(OWNER);
      const confirmed = await repo.decide(OWNER, entity!.id, "confirm", entity!.revision);
      if (confirmed.kind !== "important_date") throw new Error("expected a date");
      const fixed = await repo.update(OWNER, entity!.id, { kind: "important_date", data: { ...confirmed.data, day: 15 } }, confirmed.revision);
      expect(fixed).toMatchObject({ status: "confirmed", data: { day: 15 } });
    } finally {
      await h.close();
    }
  });

  it("app rows are added once per name even when confirmed twice concurrently", async () => {
    const { sql } = await import("kysely");
    const h = await createBrainHarness();
    try {
      await sql.raw(`CREATE SCHEMA IF NOT EXISTS "brain-people"`).execute(h.db);
      await sql.raw(`CREATE TABLE "brain-people".people (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, relation text)`).execute(h.db);
      const { addPersonToApp } = await import("../../../packages/gateway/src/brain/onboarding/seed-apps.js");
      await Promise.all([addPersonToApp(h.db, { name: "Sam Lee", relation: null }), addPersonToApp(h.db, { name: "sam lee", relation: null })]);
      await sql`DELETE FROM "brain-people".people`.execute(h.db);
      // Once Brain added a person, deleting them in the app is the owner's choice: Brain does not add them back.
      await addPersonToApp(h.db, { name: "Sam Lee", relation: null });
      expect(Number((await sql<{ n: number }>`SELECT count(*) AS n FROM "brain-people".people`.execute(h.db)).rows[0]!.n)).toBe(0);
      const links = await sql<{ n: number }>`SELECT count(*) AS n FROM brain_app_links WHERE app = 'brain-people'`.execute(h.db);
      expect(Number(links.rows[0]!.n)).toBe(1);
    } finally {
      await h.close();
    }
  });
});
