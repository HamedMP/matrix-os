// Integration lead on QA d8f13809f0: an older terminal's pane header still read '~/projects' after its shell moved to
// projects/fid-j5/repo. The pane header on both hosts names where the terminal is NOW: WS-1's live `currentFolder` when
// it is bound to the listed tab's incarnation, else the launch folder.
// Faults detected: the header reading only the launch cwd; a replaced terminal's folder (another incarnation) shown;
// a cleared or malformed live folder replacing a good launch folder; home ("") treated as unknown.
import { describe, expect, it } from "vitest";
import { terminalFolderNow } from "@matrix-os/ui/studio";

const INC = `ti_${"a".repeat(32)}`;
const OTHER = `ti_${"b".repeat(32)}`;

describe("terminalFolderNow", () => {
  it("prefers the live folder bound to this incarnation", () => {
    expect(terminalFolderNow({ cwd: "projects", incarnation: INC, currentFolder: { cwd: "projects/fid-j5/repo", incarnation: INC, updatedAt: "t" } })).toBe("projects/fid-j5/repo");
  });

  it("falls back to the launch folder for another incarnation, a cleared folder or a malformed one", () => {
    expect(terminalFolderNow({ cwd: "projects", incarnation: INC, currentFolder: { cwd: "projects/x", incarnation: OTHER, updatedAt: "t" } })).toBe("projects");
    expect(terminalFolderNow({ cwd: "projects", incarnation: INC, currentFolder: null })).toBe("projects");
    expect(terminalFolderNow({ cwd: "projects", incarnation: INC, currentFolder: { cwd: "/etc", incarnation: INC, updatedAt: "t" } })).toBe("projects");
  });

  it("home is a real folder, and nothing known is null", () => {
    expect(terminalFolderNow({ cwd: "projects", incarnation: INC, currentFolder: { cwd: "", incarnation: INC, updatedAt: "t" } })).toBe("");
    expect(terminalFolderNow({})).toBeNull();
    expect(terminalFolderNow(undefined)).toBeNull();
  });
});
