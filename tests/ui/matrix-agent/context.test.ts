import { describe, expect, it } from "vitest";
import { formatContextPreamble, normalizeAgentContext, pageContext } from "../../../packages/ui/src/matrix-agent/context";

describe("page context for the rabbit (browser use BJ-13)", () => {
  it("carries an http(s) page as a chip named by its host", () => {
    expect(pageContext("https://www.opentable.com/r/nopa?covers=2#reviews")).toEqual({
      kind: "page", id: "https://www.opentable.com/r/nopa?covers=2", label: "www.opentable.com",
    });
  });

  it("refuses other schemes, credentials and oversized URLs", () => {
    expect(pageContext("javascript:alert(1)")).toBeNull();
    expect(pageContext("file:///etc/passwd")).toBeNull();
    expect(pageContext("https://user:secret@example.com/")).toBeNull();
    expect(pageContext(`https://example.com/${"a".repeat(2_100)}`)).toBeNull();
    expect(pageContext("not a url")).toBeNull();
  });

  it("names the page's URL in the message preamble so the agent can open it", () => {
    const page = pageContext("https://example.com/menu")!;
    expect(formatContextPreamble([page])).toBe("Context: page https://example.com/menu");
  });

  it("drops a page ref whose id is not a valid page URL when context is normalized", () => {
    expect(normalizeAgentContext([{ kind: "page", id: "javascript:alert(1)", label: "x" }])).toEqual([]);
  });
});
