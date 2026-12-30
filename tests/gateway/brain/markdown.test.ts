import { describe, expect, it } from "vitest";
import { findUnlinkedMentions, linkMentions, normalizeTarget, parseNote, rewriteLinks, truncateUtf8 } from "../../../packages/gateway/src/brain/indexer/markdown.js";

describe("Brain Markdown facts", () => {
  it("reads title, aliases, wiki links and tags, ignoring code", () => {
    const note = parseNote("Projects/Launch.md", [
      "---", "aliases: [Go live, launch plan]", "tags: [work]", "---",
      "# Launch plan", "Talk to [[People/Sara Kim|Sara]] about [[Pricing#tiers]] and [[pricing]]. #q4 #Work",
      "```", "[[Not a link]] #nottag", "```", "`[[inline]]`",
    ].join("\n"));
    expect(note.title).toBe("Launch plan");
    expect(note.aliases).toEqual(["Go live", "launch plan"]);
    expect(note.links).toEqual(["people/sara kim", "pricing"]);
    expect(note.tags.sort()).toEqual(["q4", "work"]);
  });

  it("falls back to the file name for the title", () => {
    expect(parseNote("Inbox/Idea.md", "no heading").title).toBe("Idea");
    expect(normalizeTarget("Folder/Note.md|alias")).toBe("folder/note");
    expect(normalizeTarget("Note.md|alias")).toBe("note");
  });

  it("finds only unlinked, whole-word mentions and links them all in one pass", () => {
    const content = "Pricing matters. [[Pricing]] already linked. pricingx no. `Pricing` code. pricing again.";
    expect(findUnlinkedMentions(content, "Pricing").map((m) => m.index)).toEqual([0, 74]);
    const result = linkMentions(content, "Pricing", "Pricing");
    expect(result.linked).toBe(2);
    expect(result.content).toBe("[[Pricing]] matters. [[Pricing]] already linked. pricingx no. `Pricing` code. [[Pricing|pricing]] again.");
    expect(findUnlinkedMentions(result.content, "Pricing")).toEqual([]);
  });

  it("rewrites every form of an inbound link on rename", () => {
    const result = rewriteLinks("[[Old]] [[folder/Old|alias]] [[Old#h]] [[Older]]", "folder/Old.md", "folder/New.md");
    expect(result).toEqual({ content: "[[New]] [[folder/New|alias]] [[New#h]] [[Older]]", rewritten: 3 });
  });

  it("truncates UTF-8 without splitting a code point", () => {
    expect(truncateUtf8("aé", 2)).toBe("a");
    expect(Buffer.byteLength(truncateUtf8("€".repeat(100), 10))).toBeLessThanOrEqual(10);
  });
});
