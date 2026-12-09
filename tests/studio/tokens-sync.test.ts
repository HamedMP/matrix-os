// Outcome: Studio surfaces paint the exact Figma Studio colors in Light and Dark.
// Fault detected: someone edits tokens.ts/tokens.css by hand, or the Figma export changes without regenerating.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderStudioTokensCss, renderStudioTokensTs, studioCssVarName } from "../../packages/brand/scripts/sync-studio-tokens.mjs";
import { STUDIO_TOKEN_KEYS, STUDIO_TOKENS } from "../../packages/brand/src/studio/tokens";

const dir = path.resolve(__dirname, "../../packages/brand/src/studio");
const exportJson = JSON.parse(readFileSync(path.join(dir, "studio-tokens.figma.json"), "utf8"));

describe("Studio tokens", () => {
  it("checked-in tokens.ts and tokens.css equal what the Figma export generates", () => {
    expect(readFileSync(path.join(dir, "tokens.ts"), "utf8")).toBe(renderStudioTokensTs(exportJson));
    expect(readFileSync(path.join(dir, "tokens.css"), "utf8")).toBe(renderStudioTokensCss(exportJson));
  });

  it("has all 73 Studio variables in both Light and Dark", () => {
    expect(exportJson.variables).toHaveLength(73);
    expect(STUDIO_TOKEN_KEYS).toHaveLength(73 + (exportJson.brandAliases?.length ?? 0));
    for (const key of STUDIO_TOKEN_KEYS) {
      expect(STUDIO_TOKENS.light[key]).toBeTruthy();
      expect(STUDIO_TOKENS.dark[key]).toBeTruthy();
    }
  });

  it("scopes every variable under [data-studio-v2] so removing the attribute restores today's look", () => {
    const css = renderStudioTokensCss(exportJson);
    const rootBlock = css.slice(css.indexOf("[data-studio-v2] {"), css.indexOf("}"));
    for (const v of exportJson.variables) expect(rootBlock).toContain(`${studioCssVarName(v.name)}:`);
    expect(css).not.toMatch(/(^|\n)\s*:root\b/);
    expect(css).toContain("@media (prefers-color-scheme: dark)");
  });

  it("dark mode actually changes surfaces (no Light value leaked into Dark)", () => {
    expect(STUDIO_TOKENS.light["surface-base"]).toBe("#ffffff");
    expect(STUDIO_TOKENS.dark["surface-base"]).toBe("#0c0c0c");
    expect(STUDIO_TOKENS.dark["size-titlebar"]).toBe("36px");
  });
});
