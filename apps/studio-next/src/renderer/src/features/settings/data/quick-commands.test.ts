import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/terminals/actions", () => ({}));
vi.mock("@/features/terminals/layout", () => ({}));

const { draftProblem, quickArgv, useQuickCommands } = await import("./quick-commands");

const base = { name: "Run tests", run: "bun run test", keys: "", scope: null };

describe("quick commands", () => {
  it("refuses empty, multi-line and duplicate drafts in plain words", () => {
    expect(draftProblem({ ...base, name: " " }, [])).toBe("Give it a name.");
    expect(draftProblem({ ...base, run: "" }, [])).toBe("Add the command it runs.");
    expect(draftProblem({ ...base, run: "a\nb" }, [])).toMatch(/one line/);
    const saved = { ...base, id: "qc_abcd", keys: "mod+shift+t" };
    expect(draftProblem({ ...base, name: "run TESTS" }, [saved])).toBe("Another quick command has that name.");
    expect(draftProblem({ ...base, name: "Other", keys: "mod+shift+t" }, [saved])).toBe("Another quick command uses those keys.");
    expect(draftProblem(base, [saved], "qc_abcd")).toBeNull();
  });

  it("shows the command, runs it, then stays at a shell; quotes survive", () => {
    const argv = quickArgv("echo 'hi' && bun run test");
    expect(argv.slice(0, 2)).toEqual(["sh", "-lc"]);
    expect(argv[2]).toBe(`printf '$ %s\\n' 'echo '\\''hi'\\'' && bun run test'; echo 'hi' && bun run test; exec "\${SHELL:-sh}" -l`);
  });

  it("saves trimmed rows and edits in place", () => {
    const store = useQuickCommands.getState();
    const first = store.save({ ...base, name: "  Run tests " });
    expect(first.name).toBe("Run tests");
    useQuickCommands.getState().save({ ...base, name: "Tests" }, first.id);
    expect(useQuickCommands.getState().commands.map((command) => command.name)).toEqual(["Tests"]);
    useQuickCommands.getState().remove(first.id);
    expect(useQuickCommands.getState().commands).toEqual([]);
  });
});
