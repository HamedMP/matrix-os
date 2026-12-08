import { Tooltip } from "../Tooltip.js";
import { MEMORY_OFF_SENTENCE } from "./use-chat-memory-learning.js";

/**
 * "Remember this chat" (L12.3, R16): a compact switch in the composer toolbar. When off it reads "Memory off" and
 * explains that Matrix still uses what it already knows. Shared chats never learn, so the switch is not offered.
 */
export function ChatMemorySwitch({ learning, shared, error, onChange }: {
  learning: "on" | "off" | null;
  shared: boolean;
  error?: string | null;
  onChange(next: "on" | "off"): void;
}) {
  if (learning === null || shared) return null;
  const on = learning === "on";
  return (
    <span className="inline-flex items-center gap-1" data-testid="chat-memory-switch">
      <Tooltip content={on ? "Remember this chat · on" : `${MEMORY_OFF_SENTENCE} Click to turn memory on.`}>
        <button type="button" role="switch" aria-checked={on} aria-label="Remember this chat" onClick={() => onChange(on ? "off" : "on")}
          className="inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={on ? { borderColor: "var(--border-default)", color: "var(--text-secondary)" }
            : { borderColor: "var(--warning, var(--border-default))", color: "var(--text-primary)" }}>
          {on ? "Memory" : "Memory off"}
        </button>
      </Tooltip>
      {error ? <span role="alert" className="text-xs" style={{ color: "var(--studio-tint-text-failed, var(--danger-text, var(--destructive-text, var(--text-primary))))" }}>{error}</span> : null}
    </span>
  );
}
