import { describe, expect, it } from "vitest";
import { quotaTone } from "./components/settings";

// A usage window must warn before the account stops working: the owner sees orange at 80% and red at the limit.
describe("quotaTone", () => {
  it("keeps the provider colour below 80%", () => {
    expect(quotaTone(46)).toBe("ok");
    expect(quotaTone(61, "info")).toBe("info");
  });

  it("warns from 80% and reads full at the limit", () => {
    expect(quotaTone(80, "info")).toBe("warn");
    expect(quotaTone(99.5)).toBe("warn");
    expect(quotaTone(100)).toBe("full");
  });
});
