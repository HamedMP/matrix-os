import { identifyAgent } from "@matrix-os/contracts/terminal-agent-status";
import { HERDR_AGENT_SVGS } from "./herdr-agent-mark-assets.js";

export type HerdrAgentMarkKind = keyof typeof HERDR_AGENT_SVGS;

const LABELS: Record<HerdrAgentMarkKind, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  pi: "Pi",
  shell: "Shell",
};

const TINTED_MARKS: ReadonlySet<HerdrAgentMarkKind> = new Set(["opencode", "pi", "shell"]);
const SOURCES = Object.fromEntries(Object.entries(HERDR_AGENT_SVGS).map(([mark, svg]) => [
  mark, `data:image/svg+xml,${encodeURIComponent(svg).replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
])) as Record<HerdrAgentMarkKind, string>;

export interface HerdrAgentMarkProps {
  /** Resolved by the host from its terminal or chooser facts. */
  agent?: string | null;
  size?: number;
  label?: string;
  decorative?: boolean;
}

/** Resolves the pinned mark, allowing a host to supply a program fallback first. */
export function herdrAgentMarkKind(agent?: string | null): HerdrAgentMarkKind {
  const resolved = identifyAgent(agent);
  return resolved && Object.hasOwn(HERDR_AGENT_SVGS, resolved) ? resolved as HerdrAgentMarkKind : "shell";
}

/** Herdr's terminal marks with the shell as the fallback for an unknown agent. */
export function HerdrAgentMark({ agent, size = 16, label, decorative = false }: HerdrAgentMarkProps) {
  const kind = herdrAgentMarkKind(agent);
  const source = SOURCES[kind];
  return (
    <span
      data-herdr-agent={kind}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label ?? LABELS[kind]}
      aria-hidden={decorative || undefined}
      style={{ display: "inline-grid", flex: "none", width: size, height: size }}
    >
      {TINTED_MARKS.has(kind) ? (
        <span aria-hidden style={{ backgroundColor: "currentColor", maskImage: `url("${source}")`, maskSize: "contain", maskRepeat: "no-repeat" }} />
      ) : (
        <img src={source} alt="" width={size} height={size} />
      )}
    </span>
  );
}
