import { describe, expect, it } from "vitest";
import { palette, fonts, cardShadow, bootScreenText, desktopFonts, lightFg, matrixBootCopyStyles, radii } from "@matrix-os/brand";

describe("@matrix-os/brand tokens", () => {
  it("exposes the canonical landing palette", () => {
    expect(palette.forest).toBe("#434E3F");
    expect(palette.ember).toBe("#D06F25");
    expect(palette.cream).toBe("#E0E1CA");
    expect(palette.pageBg).toBe("#EEEEE2");
    expect(palette.card).toBe("#FCFCF8");
    expect(palette.border).toBe("#DCD9CC");
    expect(palette.deep).toBe("#32352E");
  });
  it("exposes Instrument display + sans fonts", () => {
    expect(fonts.display).toContain("Instrument Serif");
    expect(fonts.sans).toContain("Instrument Sans");
  });
  it("exposes the landing card shadow", () => {
    expect(cardShadow).toBe("0 0 7.5rem 0 rgba(50, 53, 46, 0.09)");
  });
  it("exposes on-dark boot screen text tokens for the visible wake and capacity copy", () => {
    expect(bootScreenText.fg).toBe(lightFg);
    expect(bootScreenText.muted).toBe("rgba(250, 250, 245, 0.72)");
    expect(bootScreenText.actionBorder).toBe("rgba(250, 250, 245, 0.35)");
    expect(bootScreenText.actionHover).toBe("rgba(250, 250, 245, 0.08)");
  });
  it("builds the boot screen copy styles from brand tokens, not a private font stack or radius", () => {
    expect(matrixBootCopyStyles).toContain(`font-family: ${desktopFonts.sans}`);
    expect(matrixBootCopyStyles).toContain(`border-radius: ${radii.control}`);
    expect(matrixBootCopyStyles).toContain(bootScreenText.muted);
    // Every color is a brand token; no private font stack or literal white.
    const colors = matrixBootCopyStyles.match(/#[0-9a-f]{6}\b|rgba?\([^)]*\)/gi) ?? [];
    expect(colors.every((color) => Object.values(bootScreenText).includes(color as never))).toBe(true);
    expect(matrixBootCopyStyles).not.toContain("-apple-system");
  });
});
