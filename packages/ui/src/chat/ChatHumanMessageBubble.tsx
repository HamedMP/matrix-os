import type { ComponentProps } from "react";

/** Shared by private and collaborative Chat timelines on every DOM shell. */
export function ChatHumanMessageBubble({ className = "", style, ...props }: ComponentProps<"div">) {
  // Studio (Figma 3b.3 Message user) restyles it through chat-transcript.css; the variables keep the legacy look elsewhere.
  return <div data-slot="bubble-content" data-selectable data-chat-human-bubble
    className={`w-fit min-w-0 max-w-full overflow-hidden rounded-2xl border px-4 py-3 text-[14px] leading-relaxed [overflow-wrap:anywhere] ${className}`}
    style={{ background: "var(--chat-human-bubble-bg, color-mix(in srgb, var(--text-primary) 7%, var(--bg-surface)))",
      borderColor: "var(--chat-human-bubble-border, color-mix(in srgb, var(--text-primary) 6%, transparent))", ...style }} {...props} />;
}
