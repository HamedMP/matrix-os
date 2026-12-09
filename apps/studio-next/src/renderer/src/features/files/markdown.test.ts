import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./markdown";

describe("files markdown preview", () => {
  it("reads the README shape from Figma 36.1 into heading, paragraph, subheading and code", () => {
    const blocks = parseMarkdown("# Matrix OS\n\nAn AI operating system.\nRun Matrix on any computer you own.\n\n## Quick start\n\n```\nmatrix login\n```\n");
    expect(blocks).toEqual([
      { kind: "h1", text: "Matrix OS" },
      { kind: "p", text: "An AI operating system. Run Matrix on any computer you own." },
      { kind: "h2", text: "Quick start" },
      { kind: "code", text: "matrix login" },
    ]);
  });

  it("drops markup to plain text so file content can never inject HTML", () => {
    const [block] = parseMarkdown("Read **the** [guide](https://x.test) <img src=x onerror=alert(1)> `now`");
    expect(block).toEqual({ kind: "p", text: "Read the guide  now" });
  });

  it("keeps list items as their own blocks", () => {
    expect(parseMarkdown("- one\n2. two").map((block) => block.kind)).toEqual(["li", "li"]);
  });
});
