// P1 (Tests & CI host follow-up on 1aa86c5129): with a tab on another Matrix computer B, Electron's right panel only
// knew the connected computer A's project folders, so WS-4's Tests & CI (routed through B's client) had no folder for
// B and could not open files there. The host now reads B's projects through B's own client and keys folders per
// computer. Faults detected: B's folder missing, A's folder used for B (same slug on both), a non-Matrix or unknown
// computer read through A's client.
import { describe, expect, it, vi } from "vitest";
import { projectPathsByComputer } from "@matrix-os/ui/studio";
import { readComputerProjects, scopedComputerSlot } from "@desktop/renderer/src/lib/scoped-computer-projects";

const computers = [{ runtimeSlot: "primary" }, { runtimeSlot: "build" }];

describe("the scoped computer's projects", () => {
  it("reads only another Matrix computer in the inventory, never the connected one, This computer, SSH or an unknown slot", () => {
    expect(scopedComputerSlot("computer:build", "primary", computers)).toBe("build");
    expect(scopedComputerSlot("computer:primary", "build", computers)).toBe("primary");
    expect(scopedComputerSlot("computer:primary", "primary", computers)).toBeNull();
    expect(scopedComputerSlot("local", "primary", computers)).toBeNull();
    expect(scopedComputerSlot("ssh:box", "primary", computers)).toBeNull();
    expect(scopedComputerSlot("computer:ghost", "primary", computers)).toBeNull();
  });

  it("parses B's project list through B's client, dropping malformed rows", async () => {
    const get = vi.fn(async () => ({ projects: [{ slug: "site", name: "site", localPath: "/home/b/site" }, { name: 42 }] }));
    const projects = await readComputerProjects({ get } as never, new AbortController().signal);
    expect(get).toHaveBeenCalledWith("/api/workspace/projects", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(projects.map((project) => [project.slug, project.localPath])).toEqual([["site", "/home/b/site"]]);
  });

  it("a slug on both computers resolves to B's own folder for B, and a project only on A has no folder on B", () => {
    const lookup = projectPathsByComputer([
      { computerId: "computer:primary", projects: [{ slug: "matrix-os", localPath: "/home/a/matrix-os" }, { slug: "only-a", localPath: "/home/a/only-a" }] },
      { computerId: "computer:build", projects: [{ slug: "matrix-os", localPath: "/home/b/matrix-os" }] },
    ]);
    expect(lookup("computer:build", "matrix-os")).toBe("/home/b/matrix-os");
    expect(lookup("computer:primary", "matrix-os")).toBe("/home/a/matrix-os");
    expect(lookup("computer:build", "only-a")).toBeNull();
  });
});
