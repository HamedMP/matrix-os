import { describe, expect, it } from "vitest";
import { createNotARepoCache } from "./projects";

// Fault caught: the sidebar re-asking source-control status for a folder that isn't a repository
// on every refresh (a 409 in the console each time), or the memory growing without bound.
describe("not-a-repository cache", () => {
  it("skips a non-repository until the TTL passes, then asks again", () => {
    let now = 0;
    const cache = createNotARepoCache(() => now, 1_000, 10);
    cache.add("door|kiki");
    expect(cache.has("door|kiki")).toBe(true);
    expect(cache.has("door|matrix-os")).toBe(false);
    now = 999;
    expect(cache.has("door|kiki")).toBe(true);
    now = 1_000;
    expect(cache.has("door|kiki")).toBe(false);
    expect(cache.size).toBe(0);
  });

  it("drops the oldest entries past its cap", () => {
    const cache = createNotARepoCache(() => 0, 1_000, 2);
    cache.add("a");
    cache.add("b");
    cache.add("c");
    expect(cache.size).toBe(2);
    expect(cache.has("a")).toBe(false);
    expect(cache.has("c")).toBe(true);
  });
});
