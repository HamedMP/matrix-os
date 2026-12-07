import { describe, expect, it } from "vitest";
import { revealedHiddenChild } from "@matrix-os/contracts";

describe("revealedHiddenChild", () => {
  it("returns the hidden root folder on the way to the selected file", () => {
    expect(revealedHiddenChild("", ".config/stripe/credentials.json")).toEqual({ path: ".config", name: ".config", kind: "directory" });
  });

  it("returns null when the next segment is not hidden", () => {
    expect(revealedHiddenChild(".config", ".config/stripe/credentials.json")).toBeNull();
  });

  it("returns a hidden file at the root as a file", () => {
    expect(revealedHiddenChild("", ".zshrc")).toEqual({ path: ".zshrc", name: ".zshrc", kind: "file" });
  });

  it("returns a hidden folder nested below a visible one", () => {
    expect(revealedHiddenChild("a", "a/.git/HEAD")).toEqual({ path: "a/.git", name: ".git", kind: "directory" });
  });

  it("treats a selected hidden directory as a directory", () => {
    expect(revealedHiddenChild("", ".config", true)).toEqual({ path: ".config", name: ".config", kind: "directory" });
  });

  it("returns null outside the selected path or without a selection", () => {
    expect(revealedHiddenChild("apps", ".config/x")).toBeNull();
    expect(revealedHiddenChild("", undefined)).toBeNull();
    expect(revealedHiddenChild("ap", "apps/.x")).toBeNull();
  });
});
