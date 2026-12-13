// Outcome: signed-out Studio lists This Mac first and each SSH server with its own terminals.
// Faults detected: SSH terminals shown under This Mac, finished terminals listed as running, offline servers shown as connected.
import { describe, expect, it } from "vitest";
import { localFactStatus, localStudioComputers, localStudioSidebarComputers, nativeTerminalDisplayName } from "@desktop/renderer/src/features/first-run/local-studio-model";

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

  // Hamed 2026-12-13: Herdr names an agent "folder · topic"; Matrix showed only the folder. A running agent's
  // terminal title (Claude Code writes its summary there) is its topic; a plain shell's title is not.
  it("takes a running agent's topic from its terminal title, not a shell's", () => {
    const agent = { ...fact("t1", "working"), title: "✳ Scaleway bare-metal memory overcommit", foreground: { name: "claude", agent: "claude" } };
    const shell = { ...fact("t2", "idle"), title: "hamed@ci:~/projects", foreground: { name: "zsh" } };
    const facts = [agent, shell] as never[];
    const computers = localStudioComputers("MacIntel", facts as never, []);
    const [computer] = localStudioSidebarComputers(computers, new Map(facts.map((entry: { id: string }) => [entry.id, entry])) as never, Date.now());
    const terminal = (id: string) => computer!.terminals.find((entry) => entry.id === id);
    expect(terminal("t1")?.agentSessionTitle).toBe("Scaleway bare-metal memory overcommit");
    expect(terminal("t2")?.agentSessionTitle).toBeUndefined();
  });

  // Hamed 2026-12-13: a fresh terminal's tab read "t1b" where Herdr shows "zsh". With no name, topic or folder yet,
  // the running program names it; the address is the last resort.
  it("names a fresh terminal after its program before its address", () => {
    expect(nativeTerminalDisplayName("t1b", { ...fact("t1b", null), foreground: { name: "zsh" } } as never)).toBe("zsh");
    expect(nativeTerminalDisplayName("t1b", { ...fact("t1b", null), program: "bash" } as never)).toBe("bash");
    expect(nativeTerminalDisplayName("t1b", fact("t1b", null) as never)).toBe("t1b");
  });

  it("maps herdr statuses onto one lane", () => {
    expect(localFactStatus({ status: "error", finished: false })).toBe("failed");
    expect(localFactStatus({ status: "working", finished: true })).toBe("done");
  });
});
