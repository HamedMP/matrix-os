import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RABBIT_LEVEL_THRESHOLDS, evidencePoints, skillLevel } from "../../../packages/contracts/src/rabbits/index.js";

describe("skill levels (spec)", () => {
  it("reaches each level exactly at its threshold", () => {
    expect(RABBIT_LEVEL_THRESHOLDS.map((points) => skillLevel(points).level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(RABBIT_LEVEL_THRESHOLDS.slice(1).map((points) => skillLevel(points - 1).level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("starts at Level 1 with no fill, and negative points never go below it", () => {
    expect(skillLevel(0)).toEqual({ level: 1, progress: 0 });
    expect(skillLevel(evidencePoints("review_reverted"))).toEqual({ level: 1, progress: 0 });
  });

  it("scores evidence by kind, eval_score as floor(score / 25)", () => {
    expect([evidencePoints("pr_merged_clean"), evidencePoints("review_accepted"), evidencePoints("tests_passed"), evidencePoints("eval_score", 71)]).toEqual([3, 2, 1, 2]);
  });

  it("is monotonic in points", () => {
    fc.assert(fc.property(fc.integer({ min: -50, max: 700 }), fc.nat(50), (points, extra) => {
      const a = skillLevel(points);
      const b = skillLevel(points + extra);
      expect(b.level > a.level || (b.level === a.level && b.progress >= a.progress)).toBe(true);
      expect(a.progress).toBeGreaterThanOrEqual(0);
      expect(a.progress).toBeLessThanOrEqual(1);
    }));
  });
});
