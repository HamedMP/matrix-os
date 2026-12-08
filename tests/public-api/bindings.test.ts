import { describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS, APP_OS_SCOPES } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, findPublicApiBindingProblems, mcpToolName, type PublicApiBinding } from "@matrix-os/contracts/public-api";

// Fault: a binding drifts from the registry (renamed op, duplicate CLI verb, bad MCP name) and CLI/MCP generation breaks.
describe("public API bindings", () => {
  it("are sound and non-empty", () => {
    expect(Object.keys(PUBLIC_API_BINDINGS).length).toBeGreaterThan(0);
    expect(findPublicApiBindingProblems(PUBLIC_API_BINDINGS)).toEqual([]);
  });

  it("name only registry operations", () => {
    for (const name of Object.keys(PUBLIC_API_BINDINGS)) expect(Object.hasOwn(APP_OS_OPERATIONS, name), name).toBe(true);
  });

  const base: PublicApiBinding = { title: "x", stability: "beta", grantableTo: ["token"], http: true };
  it.each([
    [{ "made.up": base }, "made.up: not an operation"],
    [{ "terminal.tabs.list": { ...base, stability: "stable" } }, "terminal.tabs.list: stable without cli or cliExempt"],
    [{ "terminal.tabs.list": { ...base, mcp: { server: "core", name: "Bad-Name" } } }, 'terminal.tabs.list: MCP tool name "Bad-Name" is invalid'],
    [{ "terminal.tabs.list": { ...base, grantableTo: [] } }, "terminal.tabs.list: grantable to nobody"],
    [{ "kernel.submit": base, "terminal.tabs.list": base, ...{} }, null],
  ] as const)("reports %j", (table, problem) => {
    const problems = findPublicApiBindingProblems(table as Record<string, PublicApiBinding>);
    if (problem) expect(problems).toContain(problem);
  });

  it("refuses duplicate CLI commands and MCP tools", () => {
    const table = {
      "terminal.tabs.list": { ...base, cli: { group: "x", verb: "ls" }, mcp: { server: "core" as const, name: "same" } },
      "system.describe": { ...base, cli: { group: "x", verb: "ls" }, mcp: { server: "core" as const, name: "same" } },
    };
    expect(findPublicApiBindingProblems(table)).toEqual([
      'system.describe: CLI command "x ls" also used by terminal.tabs.list',
      'system.describe: MCP tool "same" also used by terminal.tabs.list',
    ]);
  });

  it("refuses an empty table (no vacuous pass)", () => {
    expect(findPublicApiBindingProblems({})).toEqual(["No bindings"]);
  });

  it("maps dots to underscores unless mcp.name is set", () => {
    expect(mcpToolName("computers.list", {})).toBe("computers_list");
    expect(mcpToolName("agents.spawn", { mcp: { server: "agents", name: "spawn" } })).toBe("spawn");
  });

  it("keeps system.read an ordinary scope", () => {
    expect(APP_OS_SCOPES["system.read"].tier).toBe("ordinary");
  });
});
