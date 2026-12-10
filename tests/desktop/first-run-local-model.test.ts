// Outcome: signed-out Studio lists This Mac first and each SSH server with its own terminals.
// Faults detected: SSH terminals shown under This Mac, finished terminals listed as running, offline servers shown as connected.
import { describe, expect, it } from "vitest";
import { localFactStatus, localStudioComputers } from "@desktop/renderer/src/features/first-run/local-studio-model";

const fact = (id: string, status: "idle" | "working" | "blocked" | "error" | null, finished = false) => ({ id, title: id, status, statusAt: null, turn: 0, seenTurn: null, finished });

describe("signed-out Studio model", () => {
  it("groups by machine and labels the local computer 'This computer'", () => {
    const facts = [fact("a1", "working"), fact("build/b1", "blocked"), fact("old", "idle", true)] as never;
    const machines = [{ name: "build", target: "build.local", state: "connected", temporary: false }, { name: "kiki", target: "kiki", state: "unreachable", temporary: false }] as never;
    const computers = localStudioComputers("MacIntel", facts, machines);
    // Hamed 15:2x: the local computer is 'This computer' on every OS.
    expect(computers.map((c) => [c.label, c.connection])).toEqual([["This computer", "connected"], ["build", "connected"], ["kiki", "offline"]]);
    expect(computers[0]!.projects[0]!.sessions.map((s) => s.id)).toEqual(["a1"]);
    expect(computers[1]!.projects[0]!.sessions[0]).toMatchObject({ id: "build/b1", status: "needs-you", meta: "Needs you" });
    expect(localStudioComputers("Linux x86_64", [], [])[0]!.label).toBe("This computer");
  });

  it("maps herdr statuses onto one lane", () => {
    expect(localFactStatus({ status: "error", finished: false })).toBe("failed");
    expect(localFactStatus({ status: "working", finished: true })).toBe("done");
  });
});
