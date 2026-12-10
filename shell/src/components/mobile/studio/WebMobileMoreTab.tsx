"use client";

import { useState } from "react";
import { moreGroupsFor, type MoreLinkId, type StudioComputer } from "@matrix-os/contracts/mobile";

import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { useWebMobileStoreFlag } from "./use-web-mobile-studio-flag";
import { isThisComputer } from "./web-mobile-data";
import { homeComputer } from "./web-mobile-reach";
import { WebMobileSettings } from "./WebMobileSettings";
import { WebMobileStoreMount } from "./web-mobile-store-mount";
import { WebBrowserRuns } from "./WebBrowserRuns";
import { WebAcademyHome } from "./WebAcademyHome";
import { WebSharedWithMeScreen } from "./web-team-sharing-mounts";

/** Built-in paths the classic shell opens for More rows that have no Web Mobile screen. */
const CLASSIC_PATH: Partial<Record<MoreLinkId, string>> = {
  files: "__file-browser__",
  terminal: "__terminal__",
};

function MoreRow({ label, detail, onPress }: { label: string; detail: string; onPress: () => void }) {
  return (
    <button type="button" onClick={onPress} className="flex min-h-[60px] w-full flex-col justify-center border-b border-border px-4 text-left last:border-b-0">
      <span className="text-base">{label}</span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </button>
  );
}

/**
 * M12.1 More `3233:10181` on Web Mobile, from the same groups as Native.
 * swarm-stub: Agents and Schedules join when WS-4's Agents built-in is integrated (D23); Browser runs read draft #4267.
 */
export function WebMobileMoreTab({ computers, gateway, onClassic, onOpenChat }: {
  computers: readonly StudioComputer[];
  gateway: string;
  onClassic: () => void;
  /** M5: Chat in place, inside Studio. */
  onOpenChat: () => void;
}) {
  const [screen, setScreen] = useState<"list" | "store" | "settings" | "browser" | "academy">("list");
  const storeEnabled = useWebMobileStoreFlag();
  const openInClassic = useMobileShellStore((state) => state.openInClassic);
  const sharedWithMe = useMobileShellStore((state) => state.sharedWithMe);
  const openSharedWithMe = useMobileShellStore((state) => state.openSharedWithMe);
  const closeSharedWithMe = useMobileShellStore((state) => state.closeSharedWithMe);
  // The Store installs on and opens apps from this page's own computer (its launcher is here).
  const storeHome = computers.find((computer) => isThisComputer(computer, gateway)) ?? homeComputer([...computers]);

  if (sharedWithMe) return <WebSharedWithMeScreen added={sharedWithMe.added} onBack={closeSharedWithMe} />;
  if (screen === "settings") return <WebMobileSettings computers={computers} onBack={() => setScreen("list")} />;
  if (screen === "browser" && storeHome) return <WebBrowserRuns home={storeHome} onBack={() => setScreen("list")} />;
  if (screen === "academy" && storeHome) return <WebAcademyHome home={storeHome} onBack={() => setScreen("list")} />;
  if (screen === "store" && storeHome) {
    return (
      <WebMobileStoreMount
        baseUrl={storeHome.baseUrl}
        onBack={() => setScreen("list")}
        onOpenApp={(path) => openInClassic(path)}
        // swarm-stub: Chat does not take a prompt from Web Mobile yet; Build with Matrix opens Chat.
        onBuildWithMatrix={onOpenChat}
      />
    );
  }

  const available = new Set<MoreLinkId>(["shared", "chats", "apps", "files", "terminal", "settings", ...(storeEnabled && storeHome ? ["store" as const] : []), ...(storeHome ? ["browser" as const, "academy" as const] : [])]);
  const open = (id: MoreLinkId) => {
    const path = CLASSIC_PATH[id];
    if (path) openInClassic(path);
    else if (id === "chats") onOpenChat();
    else if (id === "apps") onClassic();
    else if (id === "store") setScreen("store");
    else if (id === "settings") setScreen("settings");
    else if (id === "shared") openSharedWithMe(null);
    else if (id === "browser") setScreen("browser");
    else if (id === "academy") setScreen("academy");
  };
  return (
    <div className="flex flex-1 flex-col overflow-y-auto px-4 pb-4 pt-[max(env(safe-area-inset-top),12px)]">
      <h1 className="text-[30px] font-semibold leading-[41px]">More</h1>
      <p className="pb-2 text-sm text-muted-foreground">Everything that isn&apos;t a tab</p>
      {moreGroupsFor(available).map((group) => (
        <section key={group.title} aria-label={group.title}>
          <h2 className="pb-1 pt-4 text-xs font-medium text-muted-foreground">{group.title}</h2>
          <div className="overflow-hidden rounded-[12px] border border-border">
            {group.links.map((link) => <MoreRow key={link.id} label={link.label} detail={link.detail} onPress={() => open(link.id)} />)}
          </div>
        </section>
      ))}
      <button type="button" onClick={onClassic} className="mt-4 flex min-h-11 items-center text-sm text-muted-foreground">Classic launcher</button>
    </div>
  );
}
