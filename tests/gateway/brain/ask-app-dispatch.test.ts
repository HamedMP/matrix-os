import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "kysely";
import { expect, it, vi } from "vitest";
import { BrainAskSourceSchema } from "@matrix-os/contracts/brain";
import type { BrainAnswerPort } from "../../../packages/gateway/src/brain/ask/service.js";
import { createBrainHarness, OWNER } from "./brain-test-support.js";

it.each(["owner row", "changed row", "Google-derived row"] as const)("includes only current owner-owned app snippets in Ask (%s)", async (scenario) => {
  let admit: () => Promise<void> = async () => undefined;
  const deliver = vi.fn(() => "Conference organizer [1].");
  const answer: BrainAnswerPort = {
    describe: async () => ({ available: true, label: "Test route", allowsGoogleData: false }),
    complete: async (_prompt, _signal, _route, revalidate?: () => Promise<boolean>) => {
      await admit();
      if (revalidate && !await revalidate()) throw new Error("Prompt sources changed");
      return deliver();
    },
  };
  const h = await createBrainHarness({ answer, watchVault: false });
  try {
    await writeFile(join(h.home, "apps/brain-people/matrix.json"), JSON.stringify({ author: "system", listingTrust: "first_party" }));
    await sql`CREATE SCHEMA "brain-people"`.execute(h.db);
    await sql`CREATE TABLE "brain-people".people (id text PRIMARY KEY, name text NOT NULL, notes text)`.execute(h.db);
    const id = "organizer-" + "x".repeat(300);
    const name = "Conference organizer ".repeat(20);
    await sql`INSERT INTO "brain-people".people VALUES (${id}, ${name}, 'Private contact details')`.execute(h.db);
    if (scenario === "Google-derived row") {
      const source = await h.db.insertInto("brain_sources").values({ scope_kind: "personal", scope_id: OWNER, kind: "gmail" })
        .returning("id").executeTakeFirstOrThrow();
      await h.db.insertInto("brain_source_artifacts").values({ source_id: source.id, kind: "app", app: "brain-people", ref: id }).execute();
    }
    if (scenario === "changed row") admit = async () => {
      await sql`UPDATE "brain-people".people SET notes = 'Edited while waiting for the provider' WHERE id = ${id}`.execute(h.db);
    };
    const response = await h.request("/ask", { method: "POST", body: JSON.stringify({ question: "Conference" }) });
    const result = await response.json();
    if (scenario === "owner row") {
      const source = BrainAskSourceSchema.parse(result.sources[0]);
      expect(source.title).toBe(name.slice(0, 300));
      expect(source.itemId.length).toBeLessThanOrEqual(256);
      expect(BrainAskSourceSchema.safeParse({ ...source, itemId: id }).success).toBe(false);
      expect(BrainAskSourceSchema.safeParse({ ...source, title: name }).success).toBe(false);
    }
    expect(result.status).toBe(scenario === "owner row" ? "answered" : scenario === "changed row" ? "failed" : "no_sources");
    expect(deliver).toHaveBeenCalledTimes(scenario === "owner row" ? 1 : 0);
  } finally { await h.close(); }
});
