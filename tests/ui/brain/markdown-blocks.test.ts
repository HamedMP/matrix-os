import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseBlocks, parseInline, safeHref, toggleTaskLine, wikiTargets } from "../../../packages/ui/src/brain/markdown-blocks";

describe("Brain Markdown blocks", () => {
  it("parses frontmatter, headings, paragraphs, lists, tasks, quotes, code and rules with source lines", () => {
    const blocks = parseBlocks([
      "---", "dates: 14-21 May", "people: [Maya Chen, Leo]", "---",
      "# Trip to Lisbon", "Flights booked.", "Second line.", "",
      "## To book", "- [x] Flights", "- [ ] Hotel", "", "1. one", "2. two", "",
      "> quoted", "```", "<b>raw</b>", "```", "---", "* plain",
    ].join("\n"));
    expect(blocks.map((block) => block.kind)).toEqual(["properties", "heading", "paragraph", "heading", "list", "list", "quote", "code", "rule", "list"]);
    expect(blocks[0]).toEqual({ kind: "properties", entries: [["dates", "14-21 May"], ["people", "Maya Chen, Leo"]], line: 0 });
    expect(blocks.map((block) => block.line)).toEqual([0, 4, 5, 8, 9, 12, 15, 16, 19, 20]);
    const tasks = blocks[4] as Extract<typeof blocks[number], { kind: "list" }>;
    expect(tasks.items.map((item) => [item.line, item.task?.checked])).toEqual([[9, true], [10, false]]);
    expect((blocks[5] as { ordered: boolean }).ordered).toBe(true);
    expect((blocks[7] as { text: string }).text).toBe("<b>raw</b>");
    expect((blocks[2] as { lines: unknown[] }).lines).toHaveLength(2);
  });

  it("hides comment markers, alone or inline", () => {
    const blocks = parseBlocks("# Mia\n<!-- matrix:derived source=onboarding -->\n- Relation: daughter <!-- capture:abc -->\n<!-- /matrix:derived -->");
    expect(JSON.stringify(blocks)).not.toContain("matrix:");
    expect(JSON.stringify(blocks)).not.toContain("capture:");
    expect(blocks.map((block) => block.kind)).toEqual(["heading", "list"]);
  });

  it("parses inline code, wiki links, safe links, emphasis and tags; unsafe links stay text", () => {
    const nodes = parseInline("See [[People/Maya Chen|Maya]] and [site](https://example.com) **bold *x*** `c` #travel [bad](javascript:alert(1)) https://matrix-os.com.");
    const kinds = nodes.map((node) => node.t);
    expect(kinds).toContain("wiki");
    expect(nodes.find((node) => node.t === "wiki")).toMatchObject({ t: "wiki", target: "People/Maya Chen", label: "Maya", at: 4 });
    expect(nodes.filter((node) => node.t === "link").map((node) => (node as { href: string }).href)).toEqual(["https://example.com/", "https://matrix-os.com/"]);
    expect(nodes.find((node) => node.t === "tag")).toMatchObject({ t: "tag", tag: "travel" });
    // Sibling keys are unique offsets.
    expect(new Set(nodes.map((node) => node.at)).size).toBe(nodes.length);
    expect(JSON.stringify(nodes)).toContain("javascript:alert(1)");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,x")).toBeNull();
  });

  it("toggles exactly one task line", () => {
    const text = "- [ ] a\n- [ ] b\n- [x] c";
    expect(toggleTaskLine(text, 1)).toBe("- [ ] a\n- [x] b\n- [x] c");
    expect(toggleTaskLine(text, 2)).toBe("- [ ] a\n- [ ] b\n- [ ] c");
    expect(toggleTaskLine("plain", 0)).toBe("plain");
  });

  it("lists unique wiki targets", () => {
    expect(wikiTargets("[[A]] [[a]] [[B#h|x]] [[C.md]]")).toEqual(["A", "B", "C"]);
  });

  it("never throws and keeps every source line accounted for (property)", () => {
    fc.assert(fc.property(fc.string({ maxLength: 2000 }), (text) => {
      const blocks = parseBlocks(text);
      expect(Array.isArray(blocks)).toBe(true);
      for (const block of blocks) if (block.kind === "list") for (const item of block.items) expect(item.line).toBeLessThan(text.split("\n").length);
    }), { numRuns: 200 });
  });
});
