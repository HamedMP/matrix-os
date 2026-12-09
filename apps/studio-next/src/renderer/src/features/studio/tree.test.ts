import { describe, expect, it } from "vitest";
import { toStudioComputers } from "@/platform/computers";
import type { SessionRow } from "@/platform/feature";
import { buildSessionTree, countStatuses } from "./tree";

const Glyph = () => null;
const row = (id: string, computer: string | null, project?: string, status: SessionRow["status"] = "idle"): SessionRow => ({
  id, computer, icon: Glyph, title: id, status, open: () => undefined, ...(project ? { project: { id: project, name: project } } : {}),
});

const computers = toStudioComputers([
  { runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer" },
  { runtimeSlot: "build", label: "build", availability: "offline", kind: "ssh" },
]);

describe("toStudioComputers", () => {
  it("gives the primary the violet rabbit and reads unknown availability as reconnecting", () => {
    const [main] = toStudioComputers([{ runtimeSlot: "primary", availability: "starting" }]);
    expect(main?.identity).toEqual({ emoji: "🐇", color: "violet" });
    expect(main?.health).toBe("reconnecting");
    expect(computers[1]?.kind).toBe("ssh");
  });
});

describe("buildSessionTree", () => {
  it("groups rows by computer then project and sends computer-less rows to Chats", () => {
    const tree = buildSessionTree(computers, [row("a", "primary", "p"), row("b", "primary"), row("c", null), row("d", "primary", "p"), row("x", "gone")], null);
    expect(tree.computers.map((group) => group.computer.slot)).toEqual(["primary", "build"]);
    expect(tree.computers[0]?.projects[0]?.rows.map((r) => r.id)).toEqual(["a", "d"]);
    expect(tree.computers[0]?.projects[0]?.letter).toBe("p");
    expect(tree.computers[0]?.loose.map((r) => r.id)).toEqual(["b"]);
    expect(tree.chats.map((r) => r.id)).toEqual(["c"]);
  });

  it("shows only the chosen computer", () => {
    const tree = buildSessionTree(computers, [row("a", "primary"), row("b", "build")], "build");
    expect(tree.computers.map((group) => group.computer.slot)).toEqual(["build"]);
  });

  it("counts work in flight", () => {
    expect(countStatuses([row("a", "p", undefined, "working"), row("b", "p", undefined, "needs-you"), row("c", "p", undefined, "failed")]))
      .toEqual({ working: 1, needsYou: 1, running: 2 });
  });
});
