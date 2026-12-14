import { cn } from "../lib/utils";

export const agentNames = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  pi: "Pi",
  opencode: "OpenCode",
  omp: "Oh My Pi",
  cursor: "Cursor Agent",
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
  pig: "PiG",
  "dsh-tui": "DeepSeek Harness",
  goose: "Goose",
  crush: "Crush",
  "command-code": "Command Code",
  "prime-agent": "Prime",
  ollama: "Ollama",
} as const;

type AgentMarkId = keyof typeof agentNames;
const isAgentMarkId = (id: string): id is AgentMarkId => Object.hasOwn(agentNames, id);

const aliases: Readonly<Record<string, AgentMarkId>> = {
  "claude-code": "claude",
  agy: "antigravity",
  "antigravity-cli": "antigravity",
  "github-copilot": "copilot",
  "cursor-agent": "cursor",
  "oh-my-pi": "omp",
  "grok-build": "grok",
  "kimi-code": "kimi",
  kimicodecli: "kimi",
  "kiro-cli": "kiro",
  "mastra-code": "mastracode",
  qoder: "qodercli",
  "letta-code": "letta",
};

export const agentMarkId = (raw: string | null | undefined): AgentMarkId | undefined => {
  const id = raw?.trim().toLowerCase();
  if (!id) return undefined;
  if (isAgentMarkId(id)) return id;
  if (Object.hasOwn(aliases, id)) return aliases[id];
  for (const candidate in agentNames) {
    if (isAgentMarkId(candidate) && agentNames[candidate].toLowerCase() === id) return candidate;
  }
  return undefined;
};

const fullColor = new Set([
  "claude",
  "codex",
  "antigravity",
  "amp",
  "kimi",
  "kiro",
  "pig",
  "crush",
  "qwen",
  "devin",
  "maki",
]);
const monograms: Readonly<Record<string, string>> = { letta: "Le" };

export const AgentIcon = ({
  agent,
  kind,
  size = "md",
}: {
  readonly agent?: string | null | undefined;
  readonly kind?: "shell" | "process" | undefined;
  readonly size?: "sm" | "md";
}) => {
  const id = agentMarkId(agent);
  const asset = id === "qodercli" ? "qoder" : (id ?? (agent ? "agent" : kind ? "program" : "shell"));
  const src =
    asset === "maki"
      ? new URL("../assets/harnesses/marks/maki.png", import.meta.url).href
      : new URL(`../assets/harnesses/marks/${asset}.svg`, import.meta.url).href;
  const className = cn("inline-block shrink-0 select-none", size === "sm" ? "size-3.5" : "size-4");
  if (Object.hasOwn(monograms, asset))
    return (
      <span aria-hidden="true" className={cn(className, "text-center text-caption font-semibold")}>
        {monograms[asset]}
      </span>
    );
  if (fullColor.has(asset))
    return (
      <img
        aria-hidden="true"
        data-slot="agent-icon"
        src={src}
        alt=""
        draggable={false}
        className={cn(className, "object-contain")}
      />
    );
  return (
    <span
      aria-hidden="true"
      data-slot="agent-icon"
      className={cn(className, "bg-current mask-contain mask-center mask-no-repeat")}
      style={{ maskImage: `url("${src}")` }}
    />
  );
};
