import { MessageOriginSchema, type MessageOrigin } from "@matrix-os/contracts";
import { STUDIO_KIND_ICONS } from "../studio/icon-map.js";
import { Pill } from "../studio/primitives/Pill.js";
import "./channel-origin.css";

interface ChannelChatHeaderProps {
  enabled: boolean | null;
  origin: unknown;
  /** Current link to this exact Chat, supplied by the owner-authorized host. */
  linked?: boolean;
}

const ChatIcon = STUDIO_KIND_ICONS.chat;

/** Spec 2795 C6, the channel-specific label for the shared Studio Chat header. */
export function ChannelChatHeader({ enabled, origin, linked }: ChannelChatHeaderProps) {
  if (!enabled) return null;
  const parsed = MessageOriginSchema.safeParse(origin);
  if (!parsed.success) return null;
  return <div className="matrix-channel-chat-header ph-no-capture">
    <ChatIcon aria-hidden size={14} />
    <ChannelOriginChip origin={parsed.data} />
    {linked ? <Pill tone="done">Linked</Pill> : null}
  </div>;
}

function ChannelOriginChip({ origin }: { origin: MessageOrigin }) {
  const channel = origin.channel === "whatsapp" ? "WhatsApp" : "Telegram";
  return <span className="matrix-channel-chat-title">
    {`Chat · via ${channel}${origin.maskedSender ? " " + origin.maskedSender : ""}`}
  </span>;
}
