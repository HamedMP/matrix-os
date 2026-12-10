import { describe, expect, it } from "vitest";
import { folderName } from "./api";

describe("folderName: new terminals are named after their start folder (95.7)", () => {
  it("uses the folder's last part", () => {
    expect(folderName("projects/matrix-os", [])).toBe("matrix-os");
    expect(folderName("/home/hamed/projects/kiki/", [])).toBe("kiki");
  });

  it("adds -2, -3 while the name is taken on that computer", () => {
    expect(folderName("projects/matrix-os", ["matrix-os"])).toBe("matrix-os-2");
    expect(folderName("projects/matrix-os", ["matrix-os", "matrix-os-2"])).toBe("matrix-os-3");
  });

  it("falls back to a generated name for home or an empty folder", () => {
    expect(folderName("", [], () => "warm-tide")).toBe("warm-tide");
    expect(folderName("~", [], () => "warm-tide")).toBe("warm-tide");
  });
});
