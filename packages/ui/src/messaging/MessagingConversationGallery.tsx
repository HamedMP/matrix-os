import { useState } from "react";
import type { MessageOrigin } from "@matrix-os/contracts";
import { ChatHumanMessageBubble } from "../chat/ChatHumanMessageBubble.js";
import { ChatReplyMeta } from "../chat/ChatReplyMeta.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { ChannelChatHeader } from "./ChannelChatHeader.js";
import "./messaging-conversation-gallery.css";

const CHANNELS = [{ id: "whatsapp", label: "WhatsApp" }, { id: "telegram", label: "Telegram" }];
const WHATSAPP = { channel: "whatsapp", maskedSender: "+49 •••• 2210" } satisfies MessageOrigin;
const TELEGRAM = { channel: "telegram", maskedSender: "@northwind" } satisfies MessageOrigin;

function SampleReply({ text }: { text: string }) {
  return (
    <div>
      <p className="messaging-conversation-reply">{text}</p>
      <ChatReplyMeta model="Opus 5" durationMs={14_000} onCopy={() => {
        void navigator.clipboard?.writeText(text).catch((error: unknown) => {
          console.warn("[messaging] Fixture copy failed", error instanceof Error ? error.name : "UnknownError");
        });
      }} />
    </div>
  );
}

/** Studio gallery fixture for the Matrix transcript in Figma 41.2 and 41.4. */
export function MessagingConversationGallery() {
  const [channel, setChannel] = useState("whatsapp");
  const origin = channel === "telegram" ? TELEGRAM : WHATSAPP;

  return (
    <section className="st-gallery-board" aria-label="Messaging conversations" data-studio-active="">
      <h3>Messaging conversations</h3>
      <PageTabs items={CHANNELS} value={channel} onChange={setChannel} label="Sample conversation channel" />
      <div className="messaging-conversation-gallery-pane">
        <ChannelChatHeader enabled origin={origin} linked />
        <div className="messaging-conversation-gallery-thread">
          <SampleReply text="Reminder: your 15:00 with Theo moved to 15:30. Want me to tell him you’re fine with it?" />
          <ChatHumanMessageBubble>Voice note (0:07): “Yes, and ask him to bring the Q4 numbers.”</ChatHumanMessageBubble>
          <SampleReply text="Done, I sent it. Also: 18 invoices filed, 2 need your OK." />
        </div>
      </div>
    </section>
  );
}
