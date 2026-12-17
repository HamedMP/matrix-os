import { describe, expect, it } from "vitest";
import { BrainGraphService } from "../../../packages/gateway/src/brain/graph-service.js";
import { VaultIndex } from "../../../packages/gateway/src/brain/indexer/vault-index.js";
import { bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

describe("graph same-name expansion is bounded while building (Greptile #4166)", () => {
  it("stops expanding at the bound and reports linksTruncated", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      const index = new VaultIndex(store.db, OWNER);
      for (let i = 0; i < 30; i += 1) await index.upsertNote(`Plans/p${i}.md`, "# Plan\nsee [[Plan]]", `e${i}`, new Date());
      const bounded = await new BrainGraphService(store.db, index, 50).graph({});
      expect(bounded.linksTruncated).toBe(true);
      expect(bounded.edges.length).toBeLessThanOrEqual(50);
      const full = await new BrainGraphService(store.db, index).graph({});
      expect(full.linksTruncated).toBe(false);
      expect(full.edges.length).toBe(30 * 29);
    } finally {
      await store.destroy();
    }
  });
});
