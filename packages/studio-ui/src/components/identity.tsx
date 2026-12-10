import { Monitor, Terminal } from "lucide-react";
import type { ReactNode } from "react";
import claudeLogo from "../assets/logos/claude.svg";
import openaiLogo from "../assets/logos/openai.svg";
import opencodeLogo from "../assets/logos/opencode.svg";
import piLogo from "../assets/logos/pi.svg";
import { Icon, type Glyph, GlyphIcon } from "../foundations/icons";
import { cx } from "../lib/cx";
import { AntigravityLogo } from "./antigravity-logo";
import { Spinner } from "./status";

export type AgentKind = "claude" | "codex" | "opencode" | "pi" | "hermes" | "matrix" | "shell" | "antigravity";

/**
 * Studio/Agent mark (3030:251): 16px identity tile for harnesses. Unknown harnesses get a
 * neutral letter tile (`letter`). Sizes: 14 (sidebar tree rows, Figma 95.16 `3593:690`), 16 (rows, tabs,
 * composer), 20 and 24 for headers.
 */
export function AgentMark({ agent, letter, size = 16, className, label }: { agent: AgentKind | (string & {}); letter?: string; size?: 14 | 16 | 20 | 24 | 28; className?: string; label?: string }) {
  const known = (["claude", "codex", "opencode", "pi", "hermes", "matrix", "shell", "antigravity"] as const).includes(agent as AgentKind);
  const kind = known ? (agent as AgentKind) : null;
  const logo = Math.round((size * 11) / 16);
  const radius = size <= 16 ? 4 : size <= 20 ? 5 : 6;
  const tile: Record<AgentKind, string> = {
    claude: "bg-mark-claude",
    codex: "bg-mark-codex",
    opencode: "bg-mark-opencode",
    pi: "border border-border-default bg-mark-pi",
    hermes: "bg-mark-hermes",
    matrix: "bg-brand-accent",
    shell: "bg-action-secondary text-text-muted",
    antigravity: "bg-mark-antigravity",
  };
  let content: ReactNode;
  switch (kind) {
    case "claude":
      content = <img alt="" src={claudeLogo} width={logo} height={logo} className="block" />;
      break;
    case "codex":
      content = <img alt="" src={openaiLogo} width={logo} height={logo} className="block" />;
      break;
    case "opencode":
      content = <img alt="" src={opencodeLogo} width={Math.round(logo * 0.8)} height={logo} className="block" />;
      break;
    case "pi":
      content = <img alt="" src={piLogo} width={Math.round((size * 12) / 16)} height={Math.round((size * 12) / 16)} className="block" />;
      break;
    case "antigravity":
      content = <AntigravityLogo size={Math.round((size * 12) / 16)} />;
      break;
    case "shell":
      content = <Icon icon={Terminal} size={logo} />;
      break;
    case "matrix":
    case "hermes":
      content = <span className="type-caption-medium leading-none text-brand-on-accent">{kind === "matrix" ? "M" : "H"}</span>;
      break;
    default:
      content = <span className="type-caption-medium leading-none text-text-muted">{(letter ?? agent.slice(0, 1)).toUpperCase()}</span>;
  }
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cx("inline-flex shrink-0 items-center justify-center overflow-hidden", kind ? tile[kind] : "border border-border-default bg-surface-base", className)}
      style={{ width: size, height: size, borderRadius: radius }}
    >
      {content}
    </span>
  );
}

export const COMPUTER_COLORS = ["violet", "brown", "pink", "yellow", "cyan", "lime", "fuchsia", "slate"] as const;
export type ComputerColor = (typeof COMPUTER_COLORS)[number];
export const COMPUTER_EMOJI = ["🐇", "🐙", "🦊", "🦉", "🐝", "🐢", "🦋", "🐳"] as const;
/** Section 89 computer identity: an emoji on a tile tinted with the computer's colour. */
export interface ComputerIdentity { emoji: string; color: ComputerColor }

/** Studio/Computer mark (3431:237118): sm 16px for tabs, rows and the status bar; lg 28px for the hover card and picker. */
export function ComputerMark({ identity, size = "sm", className }: { identity: ComputerIdentity; size?: "sm" | "lg"; className?: string }) {
  const px = size === "sm" ? 16 : 28;
  return (
    <span
      aria-hidden
      className={cx("inline-flex shrink-0 items-center justify-center overflow-hidden border", className)}
      style={{
        width: px,
        height: px,
        borderRadius: size === "sm" ? 4 : 7,
        borderColor: `var(--computer-${identity.color})`,
        background: `var(--computer-tint-${identity.color})`,
        fontSize: size === "sm" ? 11 : 17,
        lineHeight: 1,
      }}
    >
      {identity.emoji}
    </span>
  );
}

export type MachineState = "connected" | "reconnecting" | "offline";

/**
 * Studio/Machine chip (3031:700): where something runs. Connected dot, reconnecting spinner,
 * offline ring with faint text. Pass `identity` to lead with the section 89 mark instead of the monitor glyph.
 */
export function MachineChip({ name, state = "connected", icon = Monitor, identity, onClick, className }: {
  name: string;
  state?: MachineState;
  icon?: Glyph;
  identity?: ComputerIdentity;
  onClick?(): void;
  className?: string;
}) {
  const lead = state === "reconnecting" ? (
    <Spinner size={11} />
  ) : (
    <span aria-hidden className="inline-block size-1.5 shrink-0 rounded-full" style={state === "connected" ? { background: "var(--status-done)" } : { border: "1px solid var(--status-idle)" }} />
  );
  const body = (
    <>
      {lead}
      {identity ? <ComputerMark identity={identity} /> : <GlyphIcon glyph={icon} size={12} className={state === "offline" ? "text-text-faint" : "text-text-primary"} />}
      <span className={cx("type-caption-medium whitespace-nowrap", state === "offline" ? "text-text-faint" : "text-text-primary")}>{name}</span>
    </>
  );
  const box = cx("inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full border border-border-default bg-surface-base px-2", className);
  const title = `${name} · ${state === "connected" ? "Connected" : state === "reconnecting" ? "Reconnecting" : "Offline"}`;
  return onClick ? (
    <button type="button" onClick={onClick} title={title} className={cx(box, "hover:bg-surface-hover")}>
      {body}
    </button>
  ) : (
    <span title={title} className={box}>
      {body}
    </span>
  );
}

/**
 * Creator / person avatar (Store 3203:6884): initials on an info tint, or a picture.
 * `color` fills it with a computer colour and one white initial (Settings · Account 3050:14426,
 * Organization 3050:15940 members, Identity 3050:13691; 40px in the header cards).
 */
export function Avatar({ name, src, size = 16, color, className }: { name: string; src?: string; size?: 16 | 20 | 24 | 28 | 32 | 40; color?: ComputerColor | "brand"; className?: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, color ? 1 : 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
  return src ? (
    <img alt={name} src={src} width={size} height={size} className={cx("shrink-0 rounded-full object-cover", className)} />
  ) : (
    <span
      role="img"
      aria-label={name}
      className={cx("inline-flex shrink-0 items-center justify-center rounded-full font-medium", color === "brand" ? "text-brand-on-accent" : color ? "text-white" : "bg-tint-info text-tint-text-info", className)}
      style={{ width: size, height: size, fontSize: color ? Math.max(8, Math.round(size * 0.3)) : Math.max(8, Math.round(size * 0.42)), lineHeight: 1, ...(color ? { backgroundColor: color === "brand" ? "var(--brand-accent)" : `var(--computer-${color})` } : {}) }}
    >
      {initials}
    </span>
  );
}

