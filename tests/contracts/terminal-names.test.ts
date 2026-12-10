import { describe, expect, it } from "vitest";
import { terminalNameForFolder, TERMINAL_NAME_MAX_CHARS } from "@matrix-os/contracts";

describe("terminalNameForFolder", () => {
  it("names a terminal after the folder it starts in", () => {
    expect(terminalNameForFolder("projects", [])).toBe("projects");
    expect(terminalNameForFolder("notes/2026", [])).toBe("2026");
    expect(terminalNameForFolder("/Users/x/code/app", [])).toBe("app");
    expect(terminalNameForFolder("/Users/x/code/app/", [])).toBe("app");
    expect(terminalNameForFolder("C:\\Users\\x\\code\\api", [])).toBe("api");
  });

  it("names a project checkout after the project, not its repo folder", () => {
    expect(terminalNameForFolder("projects/fid-team-wt2/repo", [])).toBe("fid-team-wt2");
    expect(terminalNameForFolder("/home/me/projects/site/repo", [])).toBe("site");
    expect(terminalNameForFolder("repo", [])).toBe("repo");
  });

  it("names the home folder home", () => {
    expect(terminalNameForFolder("", [])).toBe("home");
    expect(terminalNameForFolder("~", [])).toBe("home");
    expect(terminalNameForFolder("~/", [])).toBe("home");
    expect(terminalNameForFolder("/Users/x", [], { home: "/Users/x" })).toBe("home");
    expect(terminalNameForFolder("/Users/x/", [], { home: "/Users/x" })).toBe("home");
    expect(terminalNameForFolder("~/code", [])).toBe("code");
  });

  it("falls back to terminal for a folder with no usable name", () => {
    expect(terminalNameForFolder("/", [])).toBe("terminal");
    expect(terminalNameForFolder("projects/..", [])).toBe("terminal");
    expect(terminalNameForFolder("   ", [])).toBe("home");
    expect(terminalNameForFolder("a/\u0007\u202e", [])).toBe("terminal");
  });

  it("strips control characters and trims the name", () => {
    expect(terminalNameForFolder("code/ my\u0000app ", [])).toBe("myapp");
  });

  it("caps a long folder name", () => {
    const long = "x".repeat(200);
    expect(terminalNameForFolder(`projects/${long}`, [])).toBe("x".repeat(TERMINAL_NAME_MAX_CHARS));
    expect(TERMINAL_NAME_MAX_CHARS).toBe(64);
  });

  it("adds -2, -3, ... when the name is taken, case-insensitively", () => {
    expect(terminalNameForFolder("projects", ["projects"])).toBe("projects-2");
    expect(terminalNameForFolder("projects", ["Projects", "PROJECTS-2"])).toBe("projects-3");
    expect(terminalNameForFolder("projects", ["projects", "projects-3"])).toBe("projects-2");
    expect(terminalNameForFolder("projects", [" projects "])).toBe("projects-2");
    expect(terminalNameForFolder("app", ["projects"])).toBe("app");
  });

  it("keeps a suffixed long name within the cap", () => {
    const long = "y".repeat(200);
    const name = terminalNameForFolder(`code/${long}`, ["y".repeat(64)]);
    expect(name).toBe(`${"y".repeat(62)}-2`);
    expect(name.length).toBe(TERMINAL_NAME_MAX_CHARS);
  });

  it("finds a free name even when many are taken", () => {
    const taken = ["home", ...Array.from({ length: 50 }, (_, i) => `home-${i + 2}`)];
    expect(terminalNameForFolder("", taken)).toBe("home-52");
  });
});
