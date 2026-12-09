import { describe, expect, it } from "vitest";
import {
  breadcrumbs, formatModified, formatSize, historyBack, historyForward, historyPush, initialHistory, joinPath, kindOf,
  officeAppFor, parentPath, previewKindOf, relativeTime, sortEntries, validChildName,
} from "./model";

const NOW = new Date("2026-12-09T18:00:00");

describe("files model", () => {
  it("joins and splits home-relative paths without leading or doubled slashes", () => {
    expect(joinPath("", "docs")).toBe("docs");
    expect(joinPath("projects/matrix-os", "README.md")).toBe("projects/matrix-os/README.md");
    expect(joinPath("projects/", "/x")).toBe("projects/x");
    expect(parentPath("projects/matrix-os/README.md")).toBe("projects/matrix-os");
    expect(parentPath("docs")).toBe("");
    expect(parentPath("")).toBe("");
  });

  it("builds a breadcrumb per folder so each segment can be clicked", () => {
    expect(breadcrumbs("projects/matrix-os")).toEqual([
      { label: "projects", path: "projects" },
      { label: "matrix-os", path: "projects/matrix-os" },
    ]);
    expect(breadcrumbs("")).toEqual([]);
  });

  it("names the kind the way the Files list shows it", () => {
    expect(kindOf({ name: "docs", type: "directory" })).toBe("Folder");
    expect(kindOf({ name: "README.md", type: "file" })).toBe("Markdown");
    expect(kindOf({ name: "package.json", type: "file" })).toBe("JSON");
    expect(kindOf({ name: "roadmap.pdf", type: "file" })).toBe("PDF");
    expect(kindOf({ name: "orzo.webp", type: "file" })).toBe("Image");
    expect(kindOf({ name: "spend.csv", type: "file" })).toBe("CSV");
    expect(kindOf({ name: "Makefile", type: "file" })).toBe("File");
    expect(kindOf({ name: "build.zst", type: "file" })).toBe("ZST");
  });

  it("formats sizes in KB and MB and dashes folders", () => {
    expect(formatSize(undefined)).toBe("—");
    expect(formatSize(0)).toBe("0 KB");
    expect(formatSize(6 * 1024)).toBe("6 KB");
    expect(formatSize(1.2 * 1024 * 1024)).toBe("1.2 MB");
    expect(formatSize(3 * 1024 * 1024 * 1024)).toBe("3 GB");
  });

  it("shows the time for recent changes and only the date for older ones", () => {
    expect(formatModified("2026-12-07T17:40:00", NOW)).toBe("Dec 7 17:40");
    expect(formatModified("2026-11-30T09:00:00", NOW)).toBe("Nov 30");
    expect(formatModified("2025-03-02T09:00:00", NOW)).toBe("Mar 2, 2025");
    expect(formatModified(undefined, NOW)).toBe("");
  });

  it("speaks Office home times like Figma (2h ago, yesterday, weekday, date)", () => {
    expect(relativeTime("2026-12-09T16:00:00", NOW)).toBe("2h ago");
    expect(relativeTime("2026-12-09T17:59:30", NOW)).toBe("just now");
    expect(relativeTime("2026-12-08T10:00:00", NOW)).toBe("yesterday");
    expect(relativeTime("2026-12-07T10:00:00", NOW)).toBe("Mon");
    expect(relativeTime("2026-12-02T10:00:00", NOW)).toBe("Dec 2");
  });

  it("keeps folders first and sorts names naturally", () => {
    const sorted = sortEntries([
      { name: "b.md", type: "file" as const },
      { name: "src", type: "directory" as const },
      { name: "a10.md", type: "file" as const },
      { name: "a2.md", type: "file" as const },
      { name: "docs", type: "directory" as const },
    ]);
    expect(sorted.map((entry) => entry.name)).toEqual(["docs", "src", "a2.md", "a10.md", "b.md"]);
  });

  it("previews markdown, text, images and PDFs and nothing else", () => {
    expect(previewKindOf("README.md")).toBe("markdown");
    expect(previewKindOf("package.json")).toBe("text");
    expect(previewKindOf("photo.PNG")).toBe("image");
    expect(previewKindOf("roadmap.pdf")).toBe("pdf");
    expect(previewKindOf("archive.zip")).toBe("none");
  });

  it("walks back and forward through visited folders and drops the forward trail on a new visit", () => {
    let history = historyPush(historyPush(initialHistory(""), "projects"), "projects/a");
    history = historyBack(history);
    expect(history.stack[history.index]).toBe("projects");
    history = historyForward(history);
    expect(history.stack[history.index]).toBe("projects/a");
    history = historyPush(historyBack(history), "data");
    expect(history.stack).toEqual(["", "projects", "data"]);
    expect(historyForward(history)).toBe(history);
    expect(historyPush(history, "data")).toBe(history);
  });

  it("refuses names that would escape the folder", () => {
    expect(validChildName("notes")).toBe(true);
    expect(validChildName("a/b")).toBe(false);
    expect(validChildName("..")).toBe(false);
    expect(validChildName("")).toBe(false);
    expect(validChildName(" ")).toBe(false);
  });

  it("routes Office files to the Docs or Sheets app", () => {
    expect(officeAppFor("contract.docx")).toBe("docs");
    expect(officeAppFor("notes.md")).toBe(null);
    expect(officeAppFor("model.xlsx")).toBe("sheets");
    expect(officeAppFor("spend.csv")).toBe("sheets");
  });
});
