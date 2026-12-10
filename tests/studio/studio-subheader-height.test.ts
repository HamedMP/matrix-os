// Outcome: the shared Chat subheader is 40px tall on both hosts (Figma 3b.2 `3036:826`, 4.2 `3064:23175`).
// Faults detected: the subheader drawn 48px (fid-polish), its overlay row and its flow row disagreeing.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../../packages/ui/src/studio/shell/shell.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

describe("Studio subheader", () => {
  it("is 40px tall, and the Web flow row does not override it", () => {
    expect(rule(".st-surface-subheader")).toMatch(/\bheight:\s*40px;/);
    expect(rule(`.st-surface-subheader[data-layout="flow"]`)).not.toMatch(/\bheight:/);
  });
});
