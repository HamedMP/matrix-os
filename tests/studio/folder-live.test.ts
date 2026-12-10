// Outcome: "Live in this folder" (Figma 99.1) lists the terminals and agents whose folder is this one or inside it, on both
// hosts, from the same rule the sidebar uses for a terminal's folder (live folder bound to its incarnation, else launch).
// Faults detected: a sibling folder with a shared prefix counted ("code/kiki-tools-2" in "code/kiki-tools"), a replaced
// terminal's stale live folder used, home not listing everything, an agent shown as a plain terminal, exited ones listed.
import { describe, expect, it } from "vitest";
import { folderLiveItems, isInsideFolder } from "../../packages/ui/src/studio/folder-page/folder-live";

describe("isInsideFolder", () => {
  it("matches the folder and its descendants only", () => {
    expect(isInsideFolder("code/kiki-tools", "code/kiki-tools")).toBe(true);
    expect(isInsideFolder("code/kiki-tools/data", "code/kiki-tools")).toBe(true);
    expect(isInsideFolder("code/kiki-tools-2", "code/kiki-tools")).toBe(false);
    expect(isInsideFolder("code", "code/kiki-tools")).toBe(false);
    expect(isInsideFolder("anything/at/all", "")).toBe(true);
  });
});

describe("folderLiveItems", () => {
  const sessions = [
    { name: "ws1:t1", title: "kiki-tools", status: "active" as const, cwd: "code/kiki-tools", process: "zsh" },
    { name: "ws1:t2", title: "tidy-csv", status: "active" as const, agent: "claude", agentVisualStatus: "running" as const, cwd: "code/kiki-tools/data" },
    { name: "ws1:t3", title: "elsewhere", status: "active" as const, cwd: "code/kiki-tools-2" },
    // Launched elsewhere, now inside: the live folder (same incarnation) wins.
    { name: "ws1:t4", title: "moved in", status: "active" as const, cwd: "", incarnation: "ti_a", currentFolder: { cwd: "code/kiki-tools", incarnation: "ti_a" } },
    // A replaced terminal's live folder (other incarnation) is not this one's: its launch folder counts.
    { name: "ws1:t5", title: "stale", status: "active" as const, cwd: "notes", incarnation: "ti_b", currentFolder: { cwd: "code/kiki-tools", incarnation: "ti_old" } },
    { name: "ws1:t6", title: "finished", status: "exited" as const, cwd: "code/kiki-tools" },
  ];

  it("lists running terminals and agents in the folder, with the agent's mark and a kind line", () => {
    expect(folderLiveItems(sessions, "code/kiki-tools")).toEqual([
      { id: "ws1:t1", kind: "terminal", title: "kiki-tools", detail: "terminal · zsh", status: "idle" },
      { id: "ws1:t2", kind: "agent", agent: "claude", title: "tidy-csv", detail: "agent · claude", status: "working" },
      { id: "ws1:t4", kind: "terminal", title: "moved in", detail: "terminal", status: "idle" },
    ]);
  });

  it("home lists every running session", () => {
    expect(folderLiveItems(sessions, "").map((item) => item.id)).toEqual(["ws1:t1", "ws1:t2", "ws1:t3", "ws1:t4", "ws1:t5"]);
  });
});
