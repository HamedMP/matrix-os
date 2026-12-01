import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appFileVersion } from "../../../packages/contracts/src/app-files";
import { SheetProposeEditsReplySchema } from "../../../packages/contracts/src/office-documents";
import { createOfficeHarness, json, type OfficeHarness } from "./helpers";

// The version a save returns must name the bytes that save published. A writer
// replacing the file right after the lock is released must not lend its
// version to this reply, or a later accept with that version would resolve
// changes the owner never reviewed.
const after = vi.hoisted(() => ({ replace: null as null | ((target: string) => Promise<void>) }));
vi.mock("../../../packages/gateway/src/owner-file-mutations", async importOriginal => {
  const original = await importOriginal<typeof import("../../../packages/gateway/src/owner-file-mutations")>();
  return {
    ...original,
    withOwnerFilePublishLock: (async (homePath, absolutePath, operation, options) => {
      const result = await original.withOwnerFilePublishLock(homePath, absolutePath, operation, options);
      if (after.replace) await after.replace(absolutePath);
      return result;
    }) as typeof original.withOwnerFilePublishLock,
  };
});

let h: OfficeHarness | null = null;
afterEach(async () => {
  after.replace = null;
  await h?.cleanup();
  h = null;
});

const EDITS = { author: "Matrix Agent", label: "Raise costs", edits: [{ op: "setCell", sheet: "Assumptions", cell: "B5", value: 20000 }] };

describe("the version an office save returns", () => {
  it("names the file this save published, not one written after its lock was released", async () => {
    h = await createOfficeHarness();
    const path = await h.copyFixture("model.xlsx");
    let ownVersion = "";
    after.replace = async (target) => {
      const mine = await stat(target, { bigint: true });
      ownVersion = appFileVersion(mine.size, mine.mtimeNs);
      await new Promise((done) => setTimeout(done, 20));
      await writeFile(target, "someone else's workbook bytes");
    };

    const reply = SheetProposeEditsReplySchema.parse(await json(await h.post("/sheets/propose-edits", { path, ...EDITS })));

    expect(reply.version).toBe(ownVersion);
    const now = await stat(join(h.home, path), { bigint: true });
    expect(reply.version).not.toBe(appFileVersion(now.size, now.mtimeNs));
  });
});
