import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("packages/ui/src/onboarding-widget/onboarding-widget.css", "utf8");

describe("onboarding widget styles", () => {
  it("uses a paired foreground for filled actions, selected chips and filters inside the rabbit", () => {
    for (const selector of [".mxo-btn--dark", '.mxo-chip[aria-pressed="true"]', '.mxo-filter[aria-pressed="true"]']) {
      const rule = css.split(selector + " {")[1]?.split("}")[0];
      expect(rule, selector).toContain("background: var(--mxo-action-fill)");
      expect(rule, selector).toContain("color: var(--mxo-action-text)");
    }
    const inline = css.split("\n.mxo-chat-content {").at(-1)?.split("}")[0];
    expect(inline).toContain("--mxo-action-fill: var(--mxo-ink)");
    expect(inline).toContain("--mxo-action-text: var(--mxo-bg)");
  });
  it("animates the working pulse from the shared green token, not a hardcoded color", () => {
    const pulse = css.match(/@keyframes mxo-pulse \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(pulse).toContain("var(--mxo-green)");
    expect(pulse).not.toMatch(/rgba?\(|#[0-9a-f]{3,8}\b/i);
  });
});
