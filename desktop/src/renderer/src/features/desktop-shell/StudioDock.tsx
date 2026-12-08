import launcherIcon from "../../../../../../home/system/icons/v3-app-gallery.png";
import type { DesktopAppKind } from "../../../../shared/desktop-analytics";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { DockAppButton } from "./DesktopTaskbar";
import SurfaceIcon from "./SurfaceIcon";
import { taskbarOrder } from "./app-switching";
import { analyticsKindForTab } from "./desktop-app-analytics";

// The dock is presentation only (D14 view boundary): its app and window shapes come from the
// taskbar ordering it shares with today's dock, and its data arrives through props.
type Tab = Parameters<typeof taskbarOrder>[0][number];
type DesktopSurface = Parameters<typeof taskbarOrder>[1][string];

/** A pinned Dock app: one icon for every window of that app kind. */
export interface StudioDockPin {
  id: string;
  title: string;
  kind: DesktopAppKind;
  /** The tab shape SurfaceIcon draws, so the pin shows the same artwork as the app's window. */
  surface: Pick<Tab, "kind" | "title" | "appIdentity" | "slug" | "icon">;
  open: () => void;
}

/** The window a pinned app's click goes to: the active one if it is this app, else the most recent. */
function pinTarget(windows: readonly Tab[], activeTabId: string | null): Tab | undefined {
  return windows.find((tab) => tab.id === activeTabId) ?? windows.at(-1);
}

/**
 * Studio dock (Figma 8.3 `3063:19356`): pinned Launcher, Chat, Terminal, Files and Browser, a
 * separator, the other running apps, then Settings. A pinned app opens when it has no window and
 * focuses or restores its window when it has one; running apps carry a dot.
 */
export default function StudioDock({
  tabs,
  surfaces,
  activeTabId,
  leading,
  trailing,
  launcherOpen,
  onOpenApps,
  onActivate,
}: {
  tabs: Tab[];
  surfaces: Record<string, DesktopSurface>;
  activeTabId: string | null;
  leading: readonly StudioDockPin[];
  trailing: readonly StudioDockPin[];
  launcherOpen: boolean;
  onOpenApps: () => void;
  onActivate: (tabId: string) => void;
}) {
  const running = taskbarOrder(tabs, surfaces);
  const pinnedKinds = new Set([...leading, ...trailing].map((pin) => pin.kind));
  const others = running.filter((tab) => {
    const kind = analyticsKindForTab(tab);
    return !kind || !pinnedKinds.has(kind);
  });

  const renderPin = (pin: StudioDockPin) => {
    const target = pinTarget(running.filter((tab) => analyticsKindForTab(tab) === pin.kind), activeTabId);
    const surface = target ? surfaces[target.id] : undefined;
    const minimized = surface?.mode === "minimized";
    return (
      <DockAppButton
        key={pin.id}
        studio
        testId={`studio-dock-${pin.id}`}
        label={!target ? `Open ${pin.title}` : minimized ? `Restore ${pin.title}` : `Focus ${pin.title}`}
        title={pin.title}
        icon={<SurfaceIcon tab={pin.surface} size={44} />}
        active={Boolean(target && activeTabId === target.id && !minimized)}
        minimized={minimized}
        running={Boolean(target)}
        onClick={() => {
          if (target) onActivate(target.id);
          else pin.open();
        }}
      />
    );
  };

  return (
    <nav
      aria-label="Running apps"
      data-studio-dock=""
      className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center"
      style={{
        zIndex: DESKTOP_Z_INDEX.nativeDesktopTaskbar,
        maxWidth: "calc(100% - 24px)",
        borderRadius: "18px",
        border: "1px solid var(--studio-border-default, var(--border-default))",
        background: "var(--studio-surface-raised, var(--bg-raised))",
        boxShadow: "var(--studio-shadow-float, 0 1px 2px 0 rgba(0, 0, 0, 0.06), 0 8px 24px 0 rgba(0, 0, 0, 0.12))",
        padding: "6px 8px 3px",
        gap: "8px",
      }}
    >
      <DockAppButton
        studio
        label={launcherOpen ? "Close App Launcher" : "Open App Launcher"}
        title="App Launcher"
        icon={<img src={launcherIcon} alt="" width={44} height={44} className="size-11 object-contain" draggable={false} />}
        pressed={launcherOpen}
        onClick={onOpenApps}
      />
      {leading.map(renderPin)}
      <span
        aria-hidden="true"
        data-studio-dock-separator=""
        className="mb-[3px] h-8 w-px shrink-0"
        style={{ background: "var(--studio-border-strong, var(--border-strong))" }}
      />
      {others.length > 0 ? (
        <div
          data-testid="desktop-taskbar-running-apps"
          className="flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {others.map((tab) => {
            const minimized = surfaces[tab.id]?.mode === "minimized";
            return (
              <DockAppButton
                key={tab.id}
                studio
                label={minimized ? `Restore ${tab.title}` : `Focus ${tab.title}`}
                title={tab.title}
                icon={<SurfaceIcon tab={tab} size={44} />}
                active={activeTabId === tab.id && !minimized}
                minimized={minimized}
                running
                onClick={() => onActivate(tab.id)}
              />
            );
          })}
        </div>
      ) : null}
      {trailing.map(renderPin)}
    </nav>
  );
}
