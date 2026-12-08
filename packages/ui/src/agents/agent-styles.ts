import type { CSSProperties } from "react";
import type { NodeAttention } from "./nodes-model.js";

export const muted: CSSProperties = { color: "var(--studio-text-muted, var(--text-tertiary, var(--muted-foreground)))" };
export const border: CSSProperties = { borderColor: "var(--studio-border-default, var(--border-subtle, var(--border)))" };

export const attentionDot: Record<NodeAttention, string> = {
  needs_you: "var(--studio-status-needs-you, #ea580c)",
  working: "var(--studio-status-working, #2563eb)",
  failed: "var(--studio-status-failed, #dc2626)",
  done: "var(--studio-status-done, #16a34a)",
  idle: "var(--studio-status-idle, #9ca3af)",
};
