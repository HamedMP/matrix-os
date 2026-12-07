// Studio app rail. Layout and states follow Orca's AppRail/AppRailFrame
// (MIT, Copyright (c) 2026 Lovecast Inc.); see THIRD_PARTY_NOTICES.md.
import { Blocks, Files, Layers, MessageSquare, Monitor, Settings } from "lucide-react";
import type { Tab } from "../../stores/tabs";
import { useTabs } from "../../stores/tabs";
import { useStudioSpike } from "../../stores/studio-spike";
import { useStudioLayout } from "../../stores/studio-layout";
import { RailButton } from "./studio-parts";
import { ICON_STROKE } from "./studio-model";

const ICON = 15;

export function StudioRail({ activeTab }: { activeTab: Tab | undefined }) {
  const open = useTabs((s) => s.openTab);
  const sidebarOpen = useStudioLayout((s) => s.sidebarOpen);
  const isChat = activeTab?.kind === "chat" || activeTab?.kind === "work";
  return (
    <nav className="studio-rail" aria-label="Studio">
      <div className="studio-rail-group">
        <RailButton label="Workspaces (⌘B)" active={sidebarOpen && activeTab?.kind !== "settings"} onClick={() => useStudioLayout.getState().toggleSidebar()}>
          <Layers size={ICON} strokeWidth={ICON_STROKE} />
        </RailButton>
        <RailButton label="Chat" active={isChat} onClick={() => open({ kind: "chat", title: "Chat", closable: false })}>
          <MessageSquare size={ICON} strokeWidth={ICON_STROKE} />
        </RailButton>
        <RailButton label="Files" active={activeTab?.kind === "files"} onClick={() => open({ kind: "files", title: "Files", slug: "files", closable: false })}>
          <Files size={ICON} strokeWidth={ICON_STROKE} />
        </RailButton>
        <RailButton label="Apps" active={activeTab?.kind === "apps"} onClick={() => open({ kind: "apps", title: "Apps" })}>
          <Blocks size={ICON} strokeWidth={ICON_STROKE} />
        </RailButton>
      </div>
      <div className="studio-rail-group">
        <RailButton label="Desktop view" onClick={() => useStudioSpike.getState().setEnabled(false)}>
          <Monitor size={ICON} strokeWidth={ICON_STROKE} />
        </RailButton>
        <RailButton label="Settings" active={activeTab?.kind === "settings"} onClick={() => open({ kind: "settings", title: "Settings" })}>
          <Settings size={ICON} strokeWidth={ICON_STROKE} />
        </RailButton>
      </div>
    </nav>
  );
}
