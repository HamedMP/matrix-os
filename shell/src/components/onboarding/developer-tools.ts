export type DeveloperToolId = "codex" | "claude-code" | "opencode" | "pi" | "antigravity";

// Same brand logos the terminal's new-session menu uses (/agent-logos/*.png).
// These are light-on-dark, so the installs chip renders them on a dark tile.
export const developerToolOptions: Array<{ id: DeveloperToolId; label: string; logoPath: string }> = [
  { id: "codex", label: "Codex", logoPath: "/agent-logos/codex.png" },
  { id: "claude-code", label: "Claude Code", logoPath: "/agent-logos/claude-code.png" },
  { id: "opencode", label: "OpenCode", logoPath: "/agent-logos/opencode-white.png" },
  { id: "pi", label: "Pi", logoPath: "/agent-logos/pi-coding-agent.png" },
  { id: "antigravity", label: "Antigravity", logoPath: "/agent-logos/antigravity.svg" },
];

// Antigravity is offered but opt-in: its native CLI is a ~300 MB download.
export const defaultDeveloperTools: DeveloperToolId[] = developerToolOptions
  .map((tool) => tool.id)
  .filter((tool) => tool !== "antigravity");

export function nextDeveloperToolsSelection(
  selectedTools: readonly DeveloperToolId[],
  tool: DeveloperToolId,
  singleChoice = false,
): DeveloperToolId[] {
  if (singleChoice) return [tool];
  const selectedToolSet = new Set(selectedTools);
  const removeTool = selectedToolSet.has(tool);
  const nextTools: DeveloperToolId[] = [];
  for (const option of developerToolOptions) {
    if (removeTool && option.id === tool) continue;
    if (option.id === tool || selectedToolSet.has(option.id)) {
      nextTools.push(option.id);
    }
  }
  return nextTools;
}

export function constrainDeveloperToolsSelection(
  selectedTools: readonly DeveloperToolId[],
  limit: number | null,
): DeveloperToolId[] {
  if (limit === null) return [...selectedTools];
  return selectedTools.slice(0, limit);
}
