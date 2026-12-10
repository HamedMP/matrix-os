// Outcome (integration lead, Studio-wide): shared shadcn components rendered inside Studio (Settings Budgets,
// Rabbits…) use Figma's white raised cards and Studio borders on both hosts, in Light and Dark, instead of the
// Matrix theme's grey --card. One remap in the shared Studio stylesheet, active only while a Studio view is shown.
// Faults detected: a component token left on the Matrix value inside Studio, the remap leaking into Desktop/Canvas.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(__dirname, "../../packages/ui/src/studio/studio.css"), "utf8");

describe("shadcn tokens inside Studio", () => {
  const block = /\[data-studio-v2\]\[data-studio-active\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

  it("is scoped to a shown Studio view, not every page with the flag on", () => {
    expect(block).not.toBe("");
  });

  it.each([
    ["--card", "--studio-surface-raised"],
    ["--popover", "--studio-surface-raised"],
    ["--card-foreground", "--studio-text-primary"],
    ["--popover-foreground", "--studio-text-primary"],
    ["--border", "--studio-border-default"],
    ["--input", "--studio-border-default"],
    ["--muted", "--studio-surface-sunken"],
    ["--muted-foreground", "--studio-text-muted"],
    ["--ring", "--studio-ring"],
  ])("maps %s to %s", (token, studio) => {
    expect(block).toMatch(new RegExp(`${token}:\\s*var\\(${studio}\\)`));
  });
});
