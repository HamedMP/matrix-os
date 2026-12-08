import { basename } from "node:path";

const resumeFlags = {
  claude: "--resume",
  codex: "resume",
  opencode: "--session",
  pi: "--session",
  agy: "--conversation",
} as const;
export type MigrationAgent = keyof typeof resumeFlags;

export function migrationAgent(command: string): MigrationAgent | undefined {
  const name = basename(command.trim().split(/\s+/, 1)[0] ?? "");
  if (name === "antigravity") return "agy";
  if (Object.hasOwn(resumeFlags, name)) return name as MigrationAgent;
  // Node-based CLI scripts may appear as the foreground interpreter.
  if (name === "node" || name === "bun") {
    const script = command.match(/(?:^|\/)(claude|codex|opencode|pi|agy)(?:\s|$)/)?.[1];
    if (script) return script as MigrationAgent;
    if (command.includes("/pi-coding-agent/")) return "pi";
  }
  return undefined;
}

/** Only an explicit resume invocation on the inspected pane identifies its conversation. */
export function resolveAgentResume(agent: MigrationAgent, command: string): string[] | undefined {
  const [executable, flag, id, ...extra] = command.trim().split(/\s+/);
  if (!executable || migrationAgent(executable) !== agent || extra.length || flag !== resumeFlags[agent]) return undefined;
  if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,255}$/.test(id)) return undefined;
  return [agent, resumeFlags[agent], id];
}
