import { renderUsage, type CommandDef } from "citty";
import { describe, expect, it } from "vitest";
import { CLI_MAP } from "@matrix-os/contracts/cli-map";
import { subCommands } from "../../packages/sync-client/src/cli/commands-table.js";

type Lazy = CommandDef | (() => Promise<CommandDef>);
async function resolve(entry: unknown): Promise<CommandDef> {
  return typeof entry === "function" ? await (entry as () => Promise<CommandDef>)() : entry as CommandDef;
}
async function commandAt(path: readonly string[]): Promise<CommandDef | null> {
  let table: Record<string, Lazy> | undefined = subCommands as Record<string, Lazy>;
  let command: CommandDef | null = null;
  for (const part of path) {
    if (!table || !Object.hasOwn(table, part)) return null;
    command = await resolve(table[part]);
    const next = typeof command.subCommands === "function" ? await (command.subCommands as () => Promise<unknown>)() : command.subCommands;
    table = next as Record<string, Lazy> | undefined;
  }
  return command;
}

// Fault: the CLI map claims a command that does not exist, or a gap has no owner (spec 2773 C1).
describe("CLI map parity", () => {
  it("has rows, and no group is empty", () => {
    expect(CLI_MAP.length).toBeGreaterThan(20);
    for (const row of CLI_MAP) if (row.status !== "missing") expect(row.paths?.length, row.command).toBeGreaterThan(0);
  });

  it("every shipped or partial command resolves and renders --help", async () => {
    let checked = 0;
    for (const row of CLI_MAP.filter((r) => r.status !== "missing")) {
      for (const path of row.paths ?? []) {
        const command = await commandAt(path);
        expect(command, `${row.command}: matrix ${path.join(" ")}`).not.toBeNull();
        expect(await renderUsage(command!), path.join(" ")).toContain("USAGE");
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it("lists sandboxed view installation, removal and undo as shipped", () => {
    const row = CLI_MAP.find((entry) => entry.paths?.some((path) => path.join(" ") === "views install"));
    expect(row?.status).toBe("shipped");
    expect(row?.paths).toEqual(expect.arrayContaining([["views", "uninstall"], ["views", "undo"]]));
  });

  it("every missing or partial row names an owner and the operation it waits for", () => {
    for (const row of CLI_MAP.filter((r) => r.status !== "shipped")) {
      expect(row.owner, row.command).toBeGreaterThanOrEqual(1);
      expect(row.blockedOn, row.command).toMatch(/^[a-z][a-z0-9_]*(\.[a-z*][a-z0-9_*]*)+$/);
    }
  });
});
