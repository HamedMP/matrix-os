import { filesLimits } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { decodeDrafts, encodeDrafts, type StoredDraft } from "./draft-storage";

const draft = (text: string): StoredDraft => ({ text, base: { text: "", version: { size: 0, mtimeMs: 1 } } });

it("round-trips drafts so unsaved edits survive a restart", () => {
  const drafts = new Map([
    ["~/a.md", draft("# A")],
    ["~/b.md", draft("# B")],
  ]);
  expect([...decodeDrafts(encodeDrafts(drafts))]).toEqual([...drafts]);
});

it("keeps the newest drafts within the storage budget", () => {
  const drafts = new Map([
    ["~/old.md", draft("x".repeat(60))],
    ["~/new.md", draft("y".repeat(60))],
  ]);
  expect([...decodeDrafts(encodeDrafts(drafts, 100)).keys()]).toEqual(["~/new.md"]);
});

it("drops drafts too large to edit and ignores corrupt storage", () => {
  const huge = new Map([["~/huge.md", draft("z".repeat(filesLimits.editableBytes + 1))]]);
  expect(decodeDrafts(encodeDrafts(huge)).size).toBe(0);
  expect(decodeDrafts("{not json").size).toBe(0);
  expect(decodeDrafts(JSON.stringify([["relative/path", draft("x")]])).size).toBe(0);
  expect(decodeDrafts(null).size).toBe(0);
});
