import antigravity from "../assets/harnesses/antigravity.png";
import claudeCode from "../assets/harnesses/claude-code.png";
import codex from "../assets/harnesses/codex.png";
import opencode from "../assets/harnesses/opencode.png";
import pi from "../assets/harnesses/pi.png";
import { cn } from "../lib/utils";

type Harness = "claude-code" | "codex" | "opencode" | "pi" | "antigravity" | "hermes";

const marks: Partial<Record<Harness, string>> = {
  "claude-code": claudeCode,
  codex,
  opencode,
  pi,
  antigravity,
};

export const harnessNames: Record<Harness, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  antigravity: "Antigravity",
  hermes: "Hermes",
};

type HarnessIconProps = { readonly harness: Harness; readonly size?: "sm" | "md" };

const HarnessIcon = ({ harness, size = "md" }: HarnessIconProps) => {
  const src = marks[harness];
  const box = size === "sm" ? "size-3.5 rounded-sm" : "size-4 rounded-sm";
  return src ? (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("block shrink-0 object-contain select-none", box)}
    />
  ) : (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center bg-muted text-caption font-semibold text-muted-foreground select-none",
        box,
      )}
    >
      {harnessNames[harness].slice(0, 1)}
    </span>
  );
};

export { HarnessIcon, type Harness };
