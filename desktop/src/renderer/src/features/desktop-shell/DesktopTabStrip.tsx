import { useUi } from "../../stores/ui";
import { DesktopTab, DesktopViewMenu } from "@matrix-os/ui";
import { useNativeDesktopMode } from "../../stores/native-desktop-mode";
import { useConnection } from "../../stores/connection";
import { enterDesktopStudio, studioViewOwner, useStudioShell } from "../../stores/studio/studio-shell";
import { useDesktopStudioGate } from "../studio/use-desktop-studio-flags";
import { PanelLeft } from "@renderer/lib/hugeicons";
import type { DesktopSurface } from "../../stores/desktop-surfaces";
import type { Tab } from "../../stores/tabs";
import DesktopTabGroup from "./DesktopTabGroup";
import SurfaceIcon from "./SurfaceIcon";

const menuOverlay = {
  acquire: () => useUi.getState().acquireRendererOverlay(),
  release: () => useUi.getState().releaseRendererOverlay(),
};

export default function DesktopTabStrip({
  tabs,
  surfaces,
  activeTabId,
  onActivate,
  onRestore,
  onClose,
  workspaceView,
  onShowDesktop,
  onToggleSidebar,
  sidebarOpen,
}: {
  tabs: Tab[];
  surfaces: Record<string, DesktopSurface>;
  activeTabId: string | null;
  onActivate: (tabId: string) => void;
  onRestore: (tabId: string) => void;
  onClose: (tab: Tab) => void;
  workspaceView: "desktop" | "tabs";
  onShowDesktop: () => void;
  onToggleSidebar: () => void;
  sidebarOpen: boolean;
}) {
  const mode = useNativeDesktopMode(state => state.mode);
  const setView = useStudioShell((state) => state.setView);
  const studioAvailable = useDesktopStudioGate((state) => state.shell) === true;
  const owner = useConnection(studioViewOwner);
  const tabbed = tabs.filter((tab) => surfaces[tab.id]?.mode === "tab");
  return (
    <DesktopTabGroup>
      <DesktopTab
        mode="iconOnly"
        label="Sidebar"
        icon={<PanelLeft />}
        selected={sidebarOpen}
        onClick={onToggleSidebar}
      />
      <DesktopViewMenu overlay={menuOverlay} tab mode={mode} selected={workspaceView === "desktop"} onShowDesktop={onShowDesktop} onModeChange={setView}
        onOpenStudio={studioAvailable && owner ? () => { enterDesktopStudio(owner); } : undefined} />
      {tabbed.map((tab) => {
        const active = workspaceView === "tabs" && tab.id === activeTabId;
        return (
          <DesktopTab
            key={tab.id}
            mode="full"
            label={tab.title}
            icon={<SurfaceIcon tab={tab} size={14} />}
            selected={active}
            canClose
            onClick={() => onActivate(tab.id)}
            onDoubleClick={() => onRestore(tab.id)}
            onRestore={() => onRestore(tab.id)}
            onClose={() => onClose(tab)}
          />
        );
      })}
    </DesktopTabGroup>
  );
}
