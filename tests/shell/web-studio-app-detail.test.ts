// Figma 3b.8 `3037:3129`: every Apps card has a second line: "Built in" for Matrix's apps, "Your app" for ones the
// owner made. Fault detected (lead, QA 3835b447f6): Matrix's default apps (author "system") had no subline, and a
// guess could label an owner's app "Built in". Unknown provenance shows nothing rather than a wrong line.
import { describe, expect, it } from "vitest";
import { webAppDetail } from "../../shell/src/components/studio/use-web-studio-apps";

describe("Apps card subline", () => {
  it("names built-ins and Matrix's default apps Built in, an owner's app Your app, and guesses nothing else", () => {
    expect(webAppDetail("__terminal__", undefined)).toBe("Built in");
    expect(webAppDetail("apps/games/2048/index.html", "system")).toBe("Built in");
    expect(webAppDetail("apps/kiki/index.html", "hamed")).toBe("Your app");
    expect(webAppDetail("apps/app-gallery/index.html", undefined)).toBeUndefined();
    expect(webAppDetail("apps/x/index.html", "  ")).toBeUndefined();
  });
});
