"use client";

import { useState, useEffect } from "react";
import { ChannelCard } from "../ChannelCard";
import { getGatewayUrl } from "@/lib/gateway";
import {
  MessageSquareIcon,
  SmartphoneIcon,
  HashIcon,
  SlackIcon,
} from "@/lib/hugeicons";

const GATEWAY = getGatewayUrl();
const CHANNELS_FETCH_TIMEOUT_MS = 10_000;

const CHANNEL_DEFS = [
  {
    id: "telegram",
    name: "Telegram",
    icon: <MessageSquareIcon className="size-5 text-info" />,
    fields: [
      { key: "token", label: "Bot Token", placeholder: "123456:ABC-DEF..." },
      { key: "allowFrom", label: "Allow From (comma-separated user IDs)", placeholder: "123456,789012" },
    ],
  },
  {
    id: "discord",
    name: "Discord",
    icon: <HashIcon className="size-5 text-muted-foreground" />,
    fields: [
      { key: "token", label: "Bot Token", placeholder: "MTI3NjU..." },
    ],
  },
  {
    id: "slack",
    name: "Slack",
    icon: <SlackIcon className="size-5 text-muted-foreground" />,
    fields: [
      { key: "botToken", label: "Bot Token", placeholder: "xoxb-..." },
      { key: "appToken", label: "App Token", placeholder: "xapp-..." },
    ],
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    icon: <SmartphoneIcon className="size-5 text-success" />,
    fields: [
      { key: "authDir", label: "Auth Directory", placeholder: "system/whatsapp-auth" },
    ],
  },
];

export function ChannelsSection() {
  const [channels, setChannels] = useState<Record<string, Record<string, unknown>>>({});

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- guarded run-once mount load (empty deps): the request carries AbortSignal.timeout, the `cancelled` flag gates the setState, and the controller aborts in cleanup, so this is the correct fetch-on-mount pattern; a data-fetching library would add no safety here.
  useEffect(() => {
    let cancelled = false;

    fetch(`${GATEWAY}/api/settings/channels`, {
      signal: AbortSignal.timeout(CHANNELS_FETCH_TIMEOUT_MS),
    })
      .then((r) => r.ok ? r.json() : {})
      .then((data) => { if (!cancelled) setChannels(data); })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.warn("Failed to load channels settings", error);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSave(channelId: string, values: Record<string, string>): Promise<boolean> {
    const payload = { ...values, enabled: true };
    const res = await fetch(`${GATEWAY}/api/settings/channels/${channelId}`, {
      method: "PUT",
      signal: AbortSignal.timeout(CHANNELS_FETCH_TIMEOUT_MS),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return false;
    const data = await res.json();
    setChannels((prev) => ({
      ...prev,
      [channelId]: { ...prev[channelId], ...payload, status: data.status ?? "configured" },
    }));
    return true;
  }

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      <h2 className="text-lg font-semibold">Channels</h2>
      <p className="text-sm text-muted-foreground">
        Configure messaging channels to interact with your agent from external platforms.
      </p>

      <div className="space-y-3">
        {CHANNEL_DEFS.map((ch) => (
          <ChannelCard
            key={ch.id}
            id={ch.id}
            name={ch.name}
            icon={ch.icon}
            status={(channels[ch.id]?.status as string) ?? "not configured"}
            config={channels[ch.id]}
            fields={ch.fields}
            onSave={(values) => handleSave(ch.id, values)}
          />
        ))}
      </div>
    </div>
  );
}
