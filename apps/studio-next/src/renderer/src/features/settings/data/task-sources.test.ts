import { describe, expect, it, vi } from "vitest";

vi.mock("@/platform/client", () => ({ currentBearer: async () => "token" }));

const { sourceKinds, taskSourceRows } = await import("./task-sources");

describe("task sources from Main", () => {
  it("marks a tracker Tasks already reads as ready, with its labels, even when Connect apps can't be read", () => {
    const sources = sourceKinds([
      { id: "s1", kind: "linear", label: "Linear · ENG" },
      { id: "s2", kind: "github", label: "GitHub · matrix-os" },
      { id: "s3", kind: "board", label: "Board · kiki" },
    ]);
    expect([...sources.keys()]).toEqual(["linear", "github"]);
    const rows = taskSourceRows({ githubReady: false, connected: new Set(), connectAppsUnavailable: true, hidden: {}, sources });
    const linear = rows.find((row) => row.id === "linear")!;
    expect(linear.ready).toBe(true);
    expect(linear.description).toBe("Start agents from Linear issues · ENG");
    expect(rows.find((row) => row.id === "github")!.ready).toBe(true);
    expect(rows.find((row) => row.id === "jira")!.ready).toBe(false);
  });

  it("keeps the old behaviour when the gateway has no task sources", () => {
    const rows = taskSourceRows({ githubReady: true, connected: new Set(["jira"]), connectAppsUnavailable: false, hidden: {}, sources: sourceKinds(null) });
    expect(rows.filter((row) => row.ready).map((row) => row.id)).toEqual(["github", "jira"]);
  });
});
