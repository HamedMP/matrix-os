/**
 * Accessible status text colours for Chat and Memory, one definition shared by Web and Electron. Studio status
 * foregrounds first, then the host's theme tokens. The final fallback is the inherited colour, never a plain body
 * colour, so an alert with every token missing still reads as distinct from normal text next to its icon.
 */
export const DANGER_TEXT_COLOR = "var(--studio-tint-text-failed, var(--danger-text, var(--destructive-text, currentColor)))";
export const WARNING_TEXT_COLOR = "var(--studio-tint-text-needs-you, var(--warning-text, currentColor))";
