import { describe, expect, it } from "vitest";
import { parseCliVersion } from "./cli";

describe("parseCliVersion", () => {
  it("reads the version from the CLI's output forms", () => {
    expect(parseCliVersion("0.3.23\n")).toBe("0.3.23");
    expect(parseCliVersion("matrix 0.3.23")).toBe("0.3.23");
    expect(parseCliVersion("@finnaai/matrix@0.4.0-beta.2")).toBe("0.4.0-beta.2");
    expect(parseCliVersion("v1.2.3")).toBe("1.2.3");
  });

  it("returns null for anything else", () => {
    expect(parseCliVersion("")).toBeNull();
    expect(parseCliVersion("command not found: matrix")).toBeNull();
    expect(parseCliVersion("1.2")).toBeNull();
  });
});
