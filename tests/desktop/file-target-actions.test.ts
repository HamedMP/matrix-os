import { describe, expect, it } from "vitest";
import { canOpenInEditor, fileTargetFullPath } from "../../desktop/src/renderer/src/features/files/file-target-actions";

describe("fileTargetFullPath", () => {
  it("prefixes home files with the Matrix home directory", () => {
    expect(fileTargetFullPath({ kind: "home", path: ".config/stripe/credentials.json", label: "credentials.json" }))
      .toBe("/home/matrix/home/.config/stripe/credentials.json");
  });

  it("joins a project file to its home-relative project root", () => {
    expect(fileTargetFullPath({ kind: "project", projectId: "app", path: "src/a.ts", label: "a.ts" }, "code/app"))
      .toBe("/home/matrix/home/code/app/src/a.ts");
  });

  it("returns null for a project file without a known root", () => {
    expect(fileTargetFullPath({ kind: "project", projectId: "app", path: "src/a.ts", label: "a.ts" })).toBeNull();
  });

  it("returns null for a worktree file", () => {
    expect(fileTargetFullPath({ kind: "project", projectId: "app", worktreeId: "wt", path: "src/a.ts", label: "a.ts" }, "code/app")).toBeNull();
  });
});

describe("canOpenInEditor", () => {
  it("offers text, markdown and extensionless files", () => {
    expect(canOpenInEditor("src/a.ts")).toBe(true);
    expect(canOpenInEditor("README.md")).toBe(true);
    expect(canOpenInEditor(".zshrc")).toBe(true);
    expect(canOpenInEditor("Dockerfile")).toBe(true);
  });

  it("does not offer binary media", () => {
    expect(canOpenInEditor("hero.png")).toBe(false);
    expect(canOpenInEditor("doc.pdf")).toBe(false);
    expect(canOpenInEditor("clip.mp4")).toBe(false);
  });
});
