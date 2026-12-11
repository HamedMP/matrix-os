const CODEX_TEST_COMMAND = /^(?:(?:pnpm|npm|bun)[ \t]+(?:run[ \t]+)?test|(?:pnpm[ \t]+exec[ \t]+|bun[ \t]+x[ \t]+|npx[ \t]+)?vitest[ \t]+run)(?:[ \t]|$)/;
const CODEX_PATCH_FILE_LIMIT = 64;

export type OrderedCodexHookEvent = "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "PermissionRequest" | "Stop" | "Interrupt";

export function isOrderedCodexHookEvent(eventName: string): eventName is OrderedCodexHookEvent {
  return eventName === "UserPromptSubmit" || eventName === "PreToolUse" || eventName === "PostToolUse" ||
    eventName === "PermissionRequest" || eventName === "Stop" || eventName === "Interrupt";
}

export function codexTerminalToolInput(payload: Record<string, unknown>): { name: "Bash" | "apply_patch"; command: string } | undefined {
  const name = payload.tool_name;
  if (name !== "Bash" && name !== "apply_patch") return;
  const toolInput = payload.tool_input;
  if (!toolInput || typeof toolInput !== "object" || !("command" in toolInput) || typeof toolInput.command !== "string") return;
  const command = toolInput.command.trim();
  if (command) return { name, command };
}

/** Use fixed descriptions so the pane status cannot retain command text or patch paths. */
export function codexTerminalHookAction(eventName: string, payload: Record<string, unknown>): string | undefined {
  if ((eventName !== "PreToolUse" && eventName !== "PermissionRequest") || payload.hook_event_name !== eventName) return;
  const input = codexTerminalToolInput(payload);
  if (!input) return;
  const { name, command } = input;
  const approval = eventName === "PermissionRequest";
  if (name === "Bash") {
    if (approval) return "Wants to run a terminal command";
    return CODEX_TEST_COMMAND.test(command) ? "Running tests" : "Running a terminal command";
  }
  if (!approval) return "Editing files";

  const lines = command.split(/\r?\n/);
  if (lines[0] !== "*** Begin Patch" || lines.at(-1) !== "*** End Patch") return;
  const files = new Set<string>();
  for (const line of lines) {
    const path = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/.exec(line)?.[1];
    if (!path) continue;
    files.add(path);
    if (files.size > CODEX_PATCH_FILE_LIMIT) return;
  }
  if (files.size > 0) return `Wants to edit ${files.size} ${files.size === 1 ? "file" : "files"}`;
}
