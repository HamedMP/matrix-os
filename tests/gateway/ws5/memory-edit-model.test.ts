import { afterAll, beforeAll, expect, it } from "vitest";
import fc from "fast-check";
import { sql } from "kysely";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { MemoryConflictError } from "../../../packages/gateway/src/memory/errors.js";
import { createWs5TestApp } from "./ws5-test-app.js";

/**
 * Model-based test of the server against specs/2783-chat-and-memory/models/OptimisticEdit.tla: random interleavings
 * of two clients' edits, Keep mine, Use theirs and refreshes against the real MemoryRepository, checking the server's
 * revision rules after every step (no lost update, 409 only for a stale base, stored state matches). The clients here
 * only choose which base revision each write sends; the UI's own conflict behaviour (the owner's text stays visible,
 * Keep mine after a newer change) is tested through the real view in tests/ui/memory/memory-page.test.tsx.
 */
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
beforeAll(async () => { h = await createWs5TestApp(); memory = new MemoryRepository(h.fixture.db as never); });
afterAll(async () => { await h?.destroy(); });

type Client = { base: number; shown: string; conflict: string | null };
type Step =
  | { kind: "edit"; client: 0 | 1; value: string }
  | { kind: "keepMine"; client: 0 | 1 }
  | { kind: "useTheirs"; client: 0 | 1 }
  | { kind: "refresh"; client: 0 | 1 };

const client = fc.constantFrom<0 | 1>(0, 1);
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("edit" as const), client, value: fc.constantFrom("Works from Stockholm", "Works from Oslo", "Works remotely") }),
  fc.record({ kind: fc.constant("keepMine" as const), client }),
  fc.record({ kind: fc.constant("useTheirs" as const), client }),
  fc.record({ kind: fc.constant("refresh" as const), client }),
);

// Fault: a stale write wins (lost update), a conflict is swallowed, or the stored text differs from the last accepted write.
it("never loses an edit and never applies a stale one, for any interleaving", async () => {
  let run = 0;
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
    run += 1;
    await sql`DELETE FROM memory_items`.execute(h.fixture.db);
    const { item } = await memory.remember(h.owner(), { content: `Base ${run}`, kind: "fact", source: { kind: "chat", label: "x" }, state: "active" });
    let server = { content: item.content, rev: item.revision };
    const clients: Client[] = [0, 1].map(() => ({ base: item.revision, shown: item.content, conflict: null }));
    const write = async (c: Client, value: string, base: number) => {
      try {
        const updated = await memory.update(h.owner(), item.id, { baseRevision: base, content: value });
        expect(base).toBe(server.rev);                         // only a current revision may commit
        expect(updated.revision).toBe(server.rev + 1);
        server = { content: value, rev: updated.revision };
        Object.assign(c, { base: updated.revision, shown: value, conflict: null });
      } catch (error: unknown) {
        if (!(error instanceof MemoryConflictError)) throw error;
        expect(base).not.toBe(server.rev);                     // a 409 only for a stale revision
        expect(error.currentRevision).toBe(server.rev);
        Object.assign(c, { shown: value, conflict: value });   // mine stays visible
      }
    };
    for (const s of steps) {
      const c = clients[s.client]!;
      if (s.kind === "edit" && c.conflict === null) await write(c, s.value, c.base);
      if (s.kind === "keepMine" && c.conflict !== null) await write(c, c.conflict, server.rev);
      if (s.kind === "useTheirs" && c.conflict !== null) Object.assign(c, { shown: server.content, base: server.rev, conflict: null });
      if (s.kind === "refresh" && c.conflict === null) Object.assign(c, { shown: server.content, base: server.rev });
      for (const each of clients) expect(each.base).toBeLessThanOrEqual(server.rev);   // BaseNeverAhead
      const stored = await memory.get(h.owner(), item.id);
      expect({ content: stored.content, rev: stored.revision }).toEqual(server);
    }
  }), { numRuns: 40 });
});
