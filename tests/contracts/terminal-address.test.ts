import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  findTerminalAddresses,
  formatTerminalAddress,
  parseTerminalAddress,
  TerminalAddressSchema,
  terminalSpaceSlug,
} from "@matrix-os/contracts/terminal-search";

const computer = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,31}$/);
const space = fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const number = fc.integer({ min: 1, max: 99_999 });

describe("terminal addresses", () => {
  it("address is <computer>:<space>/<n>: format and parse round-trip", () => {
    fc.assert(fc.property(computer, space, number, (c, s, n) => {
      const address = formatTerminalAddress({ computer: c, space: s, number: n });
      expect(address).toBe(`${c}:${s}/${n}`);
      expect(parseTerminalAddress(address)).toEqual({ computer: c, space: s, number: n });
    }));
  });

  it("rejects addresses outside the schema", () => {
    for (const bad of ["Main:x/1", "main:x/0", "main:x/100000", "main:/1", "main:x/01", ":x/1", "main:-x/1", `${"a".repeat(33)}:x/1`, "main:x/1\n"]) {
      expect(TerminalAddressSchema.safeParse(bad).success, bad).toBe(false);
      expect(parseTerminalAddress(bad), bad).toBeNull();
    }
  });

  it("finds addresses in a line of output with their columns, never URLs", () => {
    const line = "see main:matrix-os-site/3 and mac:main/12, not https://x.com/1 or a@main:x/2";
    expect(findTerminalAddresses(line).map((hit) => hit.address)).toEqual(["main:matrix-os-site/3", "mac:main/12"]);
    const [first] = findTerminalAddresses(line);
    expect(line.slice(first!.start, first!.end)).toBe("main:matrix-os-site/3");
  });

  it("the scan is literal and bounded on hostile input", () => {
    fc.assert(fc.property(fc.string({ maxLength: 10_000 }), (text) => {
      const started = performance.now();
      const hits = findTerminalAddresses(text);
      expect(hits.length).toBeLessThanOrEqual(32);
      expect(performance.now() - started).toBeLessThan(250);
      for (const hit of hits) expect(TerminalAddressSchema.safeParse(hit.address).success).toBe(true);
    }), { numRuns: 200 });
  });

  it("space slugs are valid and stable for any folder name", () => {
    fc.assert(fc.property(fc.string({ maxLength: 200 }), (name) => {
      const slug = terminalSpaceSlug(name);
      expect(slug).toMatch(/^[a-z0-9][a-z0-9._-]{0,63}$/);
      expect(terminalSpaceSlug(name)).toBe(slug);
    }));
    expect(terminalSpaceSlug("Matrix OS Site")).toBe("matrix-os-site");
  });
});
