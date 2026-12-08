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
