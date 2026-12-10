import { describe, expect, it } from "vitest";
import { toFileDiff, toRepoStatus } from "./api";
import { branchLine, changeSummary, commitLabel, includedPaths, keepSelection, pullRequestHref, splitRows, statusLetter } from "./model";
import { resolveRepo, tabProject } from "./repos";
import type { DiffHunk, RepoRef } from "./types";

const HUNK: DiffHunk = {
  header: "@@ -38,4 +38,5 @@ export function attach",
  lines: [
    { kind: "context", oldLine: 38, newLine: 38, text: "export function attach(url) {" },
    { kind: "del", oldLine: 39, newLine: null, text: "  const socket = connect(url);" },
    { kind: "add", oldLine: null, newLine: 39, text: "  const socket = connect(url, opts);" },
    { kind: "add", oldLine: null, newLine: 40, text: "  const timer = setTimeout;" },
    { kind: "context", oldLine: 40, newLine: 41, text: "  return socket;" },
  ],
};

describe("splitRows", () => {
  it("pairs a run of removed lines with the added lines after it", () => {
    const rows = splitRows(HUNK);
    expect(rows.map((row) => [row.left?.kind ?? null, row.right?.kind ?? null])).toEqual([
      ["context", "context"], ["del", "add"], [null, "add"], ["context", "context"],
    ]);
  });
});

describe("labels", () => {
  it("reads porcelain codes as the five letters", () => {
    // A merge conflict ("UU") reads as Modified: U is Untracked here.
    expect(["M", "A", "D", "R100", "??", "C", "UU", "T"].map(statusLetter)).toEqual(["M", "A", "D", "R", "U", "A", "M", "M"]);
  });

  it("writes the 83.7 branch row and 3h.1 toolbar", () => {
    expect(branchLine({ branch: "fix-ci", base: "origin/main", ahead: 2, behind: 0 })).toBe("fix-ci · 2 ahead of main");
    expect(branchLine({ branch: "fix-ci", base: "origin/main", ahead: 0, behind: 0 })).toBe("fix-ci · up to date with main");
    expect(branchLine({ branch: "spike", base: null, ahead: 0, behind: 0 })).toBe("spike");
    expect(changeSummary([{ path: "a", status: "M", additions: 3, deletions: 2 }, { path: "b", status: "A", additions: 12, deletions: 0 }])).toBe("2 files · +15 −2");
    expect(commitLabel(1)).toBe("Commit 1 file");
  });

  it("links pull requests only on https github.com", () => {
    expect(pullRequestHref("https://github.com/o/r/pull/1")).toBe("https://github.com/o/r/pull/1");
    expect(pullRequestHref("javascript:alert(1)")).toBeNull();
    expect(pullRequestHref("http://github.com/o/r/pull/1")).toBeNull();
    expect(pullRequestHref("https://evil.example/pull/1")).toBeNull();
  });
});

describe("selection and commit set", () => {
  const files = [{ path: "a", status: "M" as const, additions: 1, deletions: 0 }, { path: "b", status: "A" as const, additions: 1, deletions: 0 }];
  it("keeps the selected file while it is still changed, else the first", () => {
    expect(keepSelection(files, "b")).toBe("b");
    expect(keepSelection(files, "gone")).toBe("a");
    expect(keepSelection([], "a")).toBeNull();
  });
  it("commits every file that isn't switched off", () => {
    expect(includedPaths(files, ["a"])).toEqual(["b"]);
    expect(includedPaths(files, new Set<string>())).toEqual(["a", "b"]);
  });
});

describe("gateway replies", () => {
  it("maps the gateway status (contract studio/source-control) and leaves the PR to the PR lookup", () => {
    const raw = { branch: "fix-ci", base: "origin/main", ahead: 1, behind: 0, files: [{ path: "x.ts", status: "U", additions: 3, deletions: 0 }], truncated: false, hasRemote: true };
    expect(toRepoStatus(raw)).toEqual({ ...raw, files: [{ path: "x.ts", status: "U", additions: 3, deletions: 0 }], pullRequest: null });
  });
  it("marks a cut-short or binary diff", () => {
    expect(toFileDiff({ path: "a.png", hunks: [], truncated: true })).toEqual({ path: "a.png", hunks: [], truncated: true });
    expect(toFileDiff({ path: "a.ts", hunks: [HUNK], truncated: false })).toEqual({ path: "a.ts", hunks: [HUNK] });
  });
});

describe("which repo the panel shows", () => {
  const repo = (computer: string, slug: string, id = `proj_${slug}`): RepoRef => ({ computer, slug, id, name: slug, path: `/h/projects/${slug}/repo` });
  const byComputer = { primary: [repo("primary", "kiki"), repo("primary", "matrix-os")], "owned-1": [repo("owned-1", "site")] };

  it("follows the active tab's project, by id or by slug", () => {
    expect(resolveRepo({ computer: "primary", id: "proj_matrix-os" }, byComputer, null, ["primary"], "t1")?.slug).toBe("matrix-os");
    expect(resolveRepo({ computer: "owned-1", slug: "site" }, byComputer, null, ["primary"], "t1")?.slug).toBe("site");
  });

  it("lets a pick made on this tab win over the tab's project, but not on another tab", () => {
    const pick = { computer: "primary", slug: "kiki", tabId: "t1" };
    expect(resolveRepo({ computer: "primary", id: "proj_matrix-os" }, byComputer, pick, ["primary"], "t1")?.slug).toBe("kiki");
    expect(resolveRepo({ computer: "primary", id: "proj_matrix-os" }, byComputer, pick, ["primary"], "t2")?.slug).toBe("matrix-os");
    expect(resolveRepo(null, byComputer, pick, ["primary"], "t2")?.slug).toBe("kiki");
  });

  it("falls back to the first project, or none", () => {
    expect(resolveRepo(null, byComputer, null, ["primary"], null)?.slug).toBe("kiki");
    expect(resolveRepo(null, {}, null, ["primary"], null)).toBeNull();
  });

  it("reads a terminal tab's project from its workspace facts", () => {
    const tab = { id: "t", kind: "terminal", title: "x", computer: "primary", params: { workspaceId: "w", tabId: "a" } };
    expect(tabProject(tab, { "primary|w:a": { projectId: "proj_kiki" } as never })).toEqual({ computer: "primary", id: "proj_kiki" });
    expect(tabProject({ ...tab, kind: "chat", params: { projectId: "proj_x" } }, {})).toEqual({ computer: "primary", id: "proj_x" });
    expect(tabProject({ ...tab, computer: null }, {})).toBeNull();
  });
});
