import { AgentLaunch, type TerminalFacts } from "@mos/contracts";

type AgentId = AgentLaunch["id"];

export const agentNames: Record<AgentId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  omp: "Oh My Pi",
  cursor: "Cursor Agent",
  antigravity: "Antigravity",
  kiro: "Kiro",
  muse: "Muse",
  gemini: "Gemini CLI",
  copilot: "GitHub Copilot CLI",
  grok: "Grok CLI",
  kimi: "Kimi CLI",
  qwen: "Qwen Code",
  droid: "Factory Droid",
  devin: "Devin",
  amp: "Amp",
  cline: "Cline",
  kilo: "Kilo Code",
  qodercli: "Qoder CLI",
  hermes: "Hermes",
  letta: "Letta Code",
  mastracode: "Mastra Code",
  maki: "Maki",
};

const aliases: Partial<Record<AgentId, readonly string[]>> = {
  antigravity: ["agy", "antigravity-cli"],
  cursor: ["cursor-agent"],
  kiro: ["kiro-cli"],
  claude: ["claude-code"],
  copilot: ["github-copilot", "ghcs"],
  amp: ["amp-local"],
  grok: ["grok-build"],
  devin: ["devin-cli"],
  hermes: ["hermes-agent"],
  kilo: ["kilo-code"],
  kimi: ["kimi-code", "kimi code"],
  letta: ["letta-code"],
  opencode: ["open-code"],
  muse: ["muse-code", "muse-cli"],
  qodercli: ["qoderclicn", "qoder", "qodercn"],
  qwen: ["qwen-code"],
  gemini: ["gemini-cli"],
};

const lookup = new Map(
  AgentLaunch.shape.id.options.flatMap((id) =>
    [id, agentNames[id], ...(aliases[id] ?? [])].map((name) => [name.toLowerCase(), id] as const),
  ),
);

export const agentId = (name: string | null | undefined) => (name ? lookup.get(name.trim().toLowerCase()) : undefined);
export const agentName = (facts: TerminalFacts | undefined) => {
  const id = agentId(facts?.agent?.harness);
  return id ? agentNames[id] : "Shell";
};

const flags: Partial<Record<AgentId, string>> = {
  claude: "--resume",
  codex: "resume",
  opencode: "--session",
  pi: "--session",
  omp: "--resume",
  cursor: "--resume",
  antigravity: "--conversation",
  copilot: "--resume",
  grok: "--resume",
  kimi: "--session",
  qwen: "--resume",
  droid: "--resume",
  devin: "--resume",
  kilo: "--session",
  qodercli: "--resume",
  hermes: "--resume",
  letta: "--conversation",
  mastracode: "--thread",
};

export const resumeFor = (facts: TerminalFacts): AgentLaunch | undefined => {
  const id = agentId(facts.agent?.harness);
  if (!id) return undefined;
  if (facts.resume?.id === id && facts.resume.reference) return facts.resume;
  const args = facts.process?.argv ?? [];
  const flag = flags[id];
  const command = args.findIndex((arg) => agentId(arg.split("/").at(-1)) === id);
  const index =
    flag && command >= 0
      ? args.findIndex(
          (arg, i) =>
            i > command &&
            (arg === flag ||
              arg.startsWith(flag + "=") ||
              (id === "claude" && (arg === "--session-id" || arg.startsWith("--session-id=")))),
        )
      : -1;
  const arg = args[index];
  let value = arg && (arg === flag || arg === "--session-id") ? args[index + 1] : arg?.split("=").slice(1).join("=");
  if (id === "letta" && value === "default") {
    const at = args.indexOf("--agent");
    const agent = at >= 0 ? args[at + 1] : undefined;
    value = agent && !agent.startsWith("-") ? "default:" + agent : undefined;
  }
  if (!value || value.length >= 256) return { id, reference: null };
  const path = (id === "pi" || id === "omp") && value.startsWith("/");
  const valid = path || /^[a-z0-9._:][a-z0-9._:-]*$/i.test(value);
  return { id, reference: valid ? value : null };
};
