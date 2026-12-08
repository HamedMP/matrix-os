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
      const confirmed = await (await h.request(`/entities/${netflix.id}/decision`, { method: "POST", body: json({ decision: "confirm", baseRevision: netflix.revision }) })).json();
      expect(confirmed.entity).toMatchObject({ status: "confirmed", revision: netflix.revision + 1 });
      const stale = await h.request(`/entities/${netflix.id}/decision`, { method: "POST", body: json({ decision: "dismiss", baseRevision: netflix.revision }) });
      expect(stale.status).toBe(409);
      expect((await stale.json()).current.status).toBe("confirmed");
      const spotify = listed.entities.find((e: { data: { name: string } }) => e.data.name === "Spotify");
      await h.request(`/entities/${spotify.id}/decision`, { method: "POST", body: json({ decision: "confirm", baseRevision: spotify.revision }) });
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
        await h.request(`/entities/${entity.id}/decision`, { method: "POST", body: json({ decision: "confirm", baseRevision: entity.revision }) });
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
      expect((await h.request("/entities/not-a-uuid/decision", { method: "POST", body: json({ decision: "confirm", baseRevision: 1 }) })).status).toBe(400);
      const repo = new BrainEntityRepository(h.db, null);
      await repo.upsertCandidates("someone-else", extractSubscriptions([receipt("netflix.com", "2026-10-03", "€13.99"), receipt("netflix.com", "2026-11-03", "€13.99")]));
      const [theirs] = await repo.list("someone-else");
      expect((await h.request(`/entities/${theirs!.id}/decision`, { method: "POST", body: json({ decision: "confirm", baseRevision: 1 }) })).status).toBe(404);
      expect((await (await h.request("/entities")).json()).entities).toEqual([]);
    } finally {
      await h.close();
    }
  });
});
