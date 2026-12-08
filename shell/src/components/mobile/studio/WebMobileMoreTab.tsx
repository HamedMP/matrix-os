"use client";

import { useState } from "react";
import type { StudioComputer } from "@matrix-os/contracts/mobile";

import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { WebPushSettingsRow } from "../web-push/WebPushSettingsRow";
import { PairComputer } from "./PairComputer";
import { useWebMobileStoreFlag } from "./use-web-mobile-studio-flag";
import { isThisComputer } from "./web-mobile-data";
import { homeComputer } from "./web-mobile-reach";
import { WebMobileStoreMount } from "./web-mobile-store-mount";

const MORE_LINKS = [
  { id: "classic", label: "Classic launcher", detail: "Apps, Chat, Files and Settings as before" },
] as const;

function MoreRow({ label, detail, onPress }: { label: string; detail: string; onPress: () => void }) {
  return (
    <button type="button" onClick={onPress} className="flex min-h-[60px] flex-col justify-center text-left">
      <span className="text-base">{label}</span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </button>
  );
}

/** M12.1 More on Web Mobile: Add a computer (M19), notifications, the Store (D32) and the classic launcher. */
export function WebMobileMoreTab({ computers, gateway, onClassic }: { computers: readonly StudioComputer[]; gateway: string; onClassic: () => void }) {
  const [screen, setScreen] = useState<"list" | "store" | "pair">("list");
  const storeEnabled = useWebMobileStoreFlag();
  const openInClassic = useMobileShellStore((state) => state.openInClassic);
  // The Store installs on and opens apps from this page's own computer (its launcher is here).
  const storeHome = computers.find((computer) => isThisComputer(computer, gateway)) ?? homeComputer([...computers]);

  if (screen === "pair") return <PairComputer onBack={() => setScreen("list")} />;
  if (screen === "store" && storeHome) {
    return (
      <WebMobileStoreMount
        baseUrl={storeHome.baseUrl}
        onBack={() => setScreen("list")}
        onOpenApp={(path) => openInClassic(path)}
        // swarm-stub: Chat does not take a prompt from Web Mobile yet; Build with Matrix opens Chat.
        onBuildWithMatrix={() => openInClassic("__chat__")}
      />
    );
  }
  return (
    <div className="flex flex-1 flex-col overflow-y-auto px-4 pt-[max(env(safe-area-inset-top),12px)]">
      <h1 className="pb-2 text-[30px] font-semibold leading-[41px]">More</h1>
      <h2 className="pt-2 text-xs font-medium text-muted-foreground">Computers</h2>
      <MoreRow label="Add a computer" detail="Pair a laptop, server or Pi with its code" onPress={() => setScreen("pair")} />
      <h2 className="pt-2 text-xs font-medium text-muted-foreground">Notifications</h2>
      <WebPushSettingsRow />
      <h2 className="pt-4 text-xs font-medium text-muted-foreground">Apps</h2>
      {storeEnabled && storeHome ? <MoreRow label="Store" detail="Free apps for your computer" onPress={() => setScreen("store")} /> : null}
      {MORE_LINKS.map((link) => <MoreRow key={link.id} label={link.label} detail={link.detail} onPress={onClassic} />)}
    </div>
  );
}
