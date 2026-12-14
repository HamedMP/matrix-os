const harnesses: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  pi: "Pi",
  opencode: "OpenCode",
  hermes: "Hermes",
  openclaw: "OpenClaw",
  matrix_pi: "Matrix Pi",
  matrix_sdk: "Matrix",
  kernel: "Matrix",
  matrix_bot: "Matrix Bot",
  antigravity: "Antigravity",
  gemini: "Gemini",
  chatgpt: "ChatGPT",
  claude_ai: "Claude",
};

export function sessionHarness(driver?: string | null) {
  const key = driver?.toLowerCase().replace(/^claude[-_]code$/, "claude").replace(/^open[-_]code$/, "opencode") ?? "";
  const logo = key === "matrix_pi" ? "pi"
    : key === "chatgpt" ? "codex"
    : key === "claude_ai" ? "claude"
    : ["kernel", "matrix_bot", "matrix_sdk"].includes(key) ? "matrix"
    : key;
  return { name: Object.hasOwn(harnesses, key) ? harnesses[key] : driver, logo };
}
