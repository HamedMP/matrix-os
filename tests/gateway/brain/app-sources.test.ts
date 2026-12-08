import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrainSearchResponseSchema } from "@matrix-os/contracts/brain";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

async function installApp(h: BrainHarness, slug: string, author: string, table: string, columns: string) {
  await mkdir(join(h.home, "apps", slug), { recursive: true });
  await writeFile(join(h.home, "apps", slug, "matrix.json"), JSON.stringify({ name: slug, author, listingTrust: author === "system" ? "first_party" : "owner" }));
  await sql.raw(`CREATE SCHEMA IF NOT EXISTS "${slug}"`).execute(h.db);
  await sql.raw(`CREATE TABLE IF NOT EXISTS "${slug}"."${table}" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ${columns}, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now())`).execute(h.db);
}

describe("Brain search over first-party app tables", () => {
  let h: BrainHarness;
  beforeEach(async () => { h = await createBrainHarness(); });
  afterEach(async () => { await h.close(); });
  const search = async (q: string) => BrainSearchResponseSchema.parse(await (await h.request(`/search?q=${encodeURIComponent(q)}`)).json());

  it("finds Notes-app and People rows in place, with true counts and the app to open", async () => {
    await installApp(h, "notes", "system", "notes", "title text, content text, tags text");
    await installApp(h, "brain-people", "system", "people", "name text, relation text, notes text");
    await sql`INSERT INTO notes.notes (title, content) VALUES ('Passport', 'Renew the passport in March'), ('Groceries', 'milk')`.execute(h.db);
    await sql`INSERT INTO "brain-people".people (name, relation, notes) VALUES ('Maya Chen', 'friend', 'passport photo tips')`.execute(h.db);
    const result = await search("passport");
    const apps = result.groups.find((group) => group.type === "app");
    expect(apps?.total).toBe(2);
    expect(apps?.results.map((r) => [r.appSlug, r.title, r.source.label]).sort()).toEqual([["brain-people", "Maya Chen", "People"], ["notes", "Passport", "Notes"]]);
    expect(result.searched.app).toBe(3);
    expect(apps?.results.every((r) => r.path === null && r.snippet.highlights.length > 0)).toBe(true);
  });

  it("skips an owner app that only shares a slug, and apps whose table is missing", async () => {
    await installApp(h, "notes", "owner", "notes", "title text, content text");
    await sql`INSERT INTO notes.notes (title, content) VALUES ('Passport', 'private owner app')`.execute(h.db);
    await mkdir(join(h.home, "apps", "todo"), { recursive: true });
    await writeFile(join(h.home, "apps", "todo", "matrix.json"), JSON.stringify({ author: "system", listingTrust: "first_party" }));
    const result = await search("passport");
    expect(result.groups.find((group) => group.type === "app")).toBeUndefined();
    expect(result.searched.app).toBe(0);
  });
});

describe("Ask over first-party app rows", () => {
  it("cites a Subscriptions row with its renewal date and the app that holds it", async () => {
    const prompts: string[] = [];
    const h = await createBrainHarness({ answer: { describe: async () => ({ available: true, label: "Stub", allowsGoogleData: false }), complete: async (prompt) => { prompts.push(prompt); return "Netflix renews on 2026-12-20 [1]."; } } });
    try {
      await installApp(h, "brain-subscriptions", "system", "subscriptions", "name text, amount_minor integer, currency text, cadence text, renews_on date, remind_days_before integer, cancel_url text, used_on date");
      await sql`INSERT INTO "brain-subscriptions".subscriptions (name, amount_minor, currency, cadence, renews_on) VALUES ('Netflix', 1299, 'EUR', 'monthly', '2026-12-20'), ('Gym', 3000, 'EUR', 'monthly', '2026-12-28')`.execute(h.db);
      const result = await (await h.request("/ask", { method: "POST", body: JSON.stringify({ question: "When does Netflix renew?" }), headers: { "content-type": "application/json" } })).json();
      expect(result.status).toBe("answered");
      expect(result.sources[0]).toMatchObject({ n: 1, type: "app", title: "Netflix", appSlug: "brain-subscriptions", appLabel: "Subscriptions", path: null });
      expect(result.sources[0].excerpt).toContain("renews on: 2026-12-20");
      expect(prompts[0]).toContain("renews on: 2026-12-20");
      expect(result.sources.some((source: { title: string }) => source.title === "Gym")).toBe(false);
    } finally {
      await h.close();
    }
  });
});
