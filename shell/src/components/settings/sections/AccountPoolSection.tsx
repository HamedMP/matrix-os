"use client";
import { useMemo } from "react";
import { AccountPoolCard, createAccountPoolClient } from "@matrix-os/ui/ai-accounts";
import { getGatewayUrl } from "@/lib/gateway";
import { useChatContext } from "@/stores/chat-context";
import { useSettingsComputer } from "./SettingsComputerBoundary";

/** The account pool card under Agents & providers on Web (spec 2792 LC-18, LC-25). */
export function AccountPoolSection() {
  const computer = useSettingsComputer();
  const chat = useChatContext();
  const base = computer?.gatewayUrl ?? chat?.gatewayUrl ?? getGatewayUrl();
  const isCurrent = chat?.isCurrentAuthority;
  const client = useMemo(() => {
    return createAccountPoolClient(async (path, init) => {
      if (isCurrent && !isCurrent()) throw new Error("Settings computer changed");
      const send = computer?.fetch ?? fetch;
      return send(`${base}${path}`, { ...init, credentials: "same-origin", redirect: "error", cache: "no-store",
        signal: init.signal ?? AbortSignal.timeout(10_000) });
    });
  }, [computer, base, isCurrent]);
  // 5.5 switching choices are live (WS-5 4a589325ac + WS-15 9eafd9b992), still opt-in and per harness.
  return <div className="pb-6"><AccountPoolCard key={JSON.stringify([base, chat?.authorityKey])} client={client} midTaskSwitchAvailable /></div>;
}
