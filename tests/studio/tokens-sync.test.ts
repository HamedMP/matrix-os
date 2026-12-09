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

  // Hamed (2026-12-08): Working read as Needs you (both amber/orange). Working is now the info blue.
  it("Working is blue and distinct from Needs you in both modes", () => {
    expect(STUDIO_TOKENS.light["status-working"]).toBe("#3b82f6");
    expect(STUDIO_TOKENS.dark["status-working"]).toBe("#60a5fa");
    expect(STUDIO_TOKENS.light["tint-working"]).toBe("#3b82f61a");
    expect(STUDIO_TOKENS.dark["tint-working"]).toBe("#60a5fa2e");
    expect(STUDIO_TOKENS.light["tint-text-working"]).toBe("#1d4ed8");
    expect(STUDIO_TOKENS.dark["tint-text-working"]).toBe("#93c5fd");
    for (const mode of ["light", "dark"] as const) {
      expect(STUDIO_TOKENS[mode]["status-working"]).not.toBe(STUDIO_TOKENS[mode]["status-needs-you"]);
    }
  });

  // Computer identity (Figma section 89 `3431:237035`): 8 accents + their tile tints, none of them a status color.
  it("has the 8 computer identity colors and tints, distinct from every status color", () => {
    const colors = ["violet", "brown", "pink", "yellow", "cyan", "lime", "fuchsia", "slate"] as const;
    expect(STUDIO_TOKENS.light["computer-violet"]).toBe("#7c3aed");
    expect(STUDIO_TOKENS.dark["computer-violet"]).toBe("#a78bfa");
    expect(STUDIO_TOKENS.light["computer-tint-violet"]).toBe("#7c3aed24");
    expect(STUDIO_TOKENS.dark["computer-tint-violet"]).toBe("#a78bfa38");
    for (const mode of ["light", "dark"] as const) {
      const statuses = new Set(["working", "needs-you", "done", "failed", "info"].map((s) => STUDIO_TOKENS[mode][`status-${s}` as keyof typeof STUDIO_TOKENS.light]));
      for (const color of colors) {
        const accent = STUDIO_TOKENS[mode][`computer-${color}` as keyof typeof STUDIO_TOKENS.light];
        expect(accent).toMatch(/^#[0-9a-f]{6}$/);
        expect(statuses.has(accent)).toBe(false);
        expect(STUDIO_TOKENS[mode][`computer-tint-${color}` as keyof typeof STUDIO_TOKENS.light]).toBe(`${accent}${mode === "light" ? "24" : "38"}`);
      }
    }
  });

  // Team 15.1 actor avatars (requests/ws11-to-ws3-team-avatar-tokens.md): white lettering stays ≥ 4.5:1 in both modes.
  it("has the three avatar fills, each dark enough for light lettering", () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    expect(STUDIO_TOKENS.light["avatar-purple"]).toBe("#6d28d9");
    expect(STUDIO_TOKENS.light["avatar-teal"]).toBe("#0e7490");
    expect(STUDIO_TOKENS.light["avatar-rust"]).toBe("#b45309");
    for (const mode of ["light", "dark"] as const) {
      const on = luminance(STUDIO_TOKENS[mode]["brand-on-accent"]);
      for (const name of ["avatar-purple", "avatar-teal", "avatar-rust"] as const) {
        expect((on + 0.05) / (luminance(STUDIO_TOKENS[mode][name]) + 0.05)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("has all 92 Studio variables in both Light and Dark", () => {
    expect(exportJson.variables).toHaveLength(92);
    expect(STUDIO_TOKEN_KEYS).toHaveLength(92 + (exportJson.brandAliases?.length ?? 0));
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
