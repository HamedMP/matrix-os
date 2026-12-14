import { useEffect, useState, type ReactNode } from "react";
import { invoke, onEvent } from "../../lib/operator";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { desktopPlatform } from "../../lib/desktop-platform";
import { titlebarLayout } from "../../lib/titlebar-chrome";
import DesktopHeaderTabs from "../desktop-shell/DesktopHeaderTabs";
import DesktopModeControls from "../desktop-shell/DesktopModeControls";
import { useClientViewMode } from "../../stores/studio/studio-shell";
import { useDesktopStudioGate } from "../studio/use-desktop-studio-flags";

export default function NavigationHeader({ status }: { status?: ReactNode }) {
  // While Studio is shown its own titlebar is the window's header: this one must not stay mounted beneath it,
  // where assistive tech would still find its tabs and a second Talk mic.
  const studioShown = useClientViewMode(useDesktopStudioGate((s) => s.shell === true)) === "studio";
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (studioShown) return;
    let active = true;
    let eventReceived = false;
    const unsubscribe = onEvent("window:fullscreen-changed", ({ fullscreen }) => {
      eventReceived = true;
      setFullscreen(fullscreen);
    });
    void invoke("window:get-fullscreen", {}).then(snapshot => {
      if (active && !eventReceived) setFullscreen(snapshot?.fullscreen === true);
    }).catch((error: unknown) => console.warn("[window] Fullscreen state unavailable", error instanceof Error ? error.name : "UnknownError"));
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [studioShown]);
  const layout = titlebarLayout(desktopPlatform(), fullscreen);
  if (studioShown) return null;
  const handleTitlebarDoubleClick = (event: React.MouseEvent<HTMLElement>) => {
    const target = event.target;
    if (target instanceof Element && target.closest("button,input,a,[role='button'],[role='tab']")) return;
    void invoke("window:toggle-maximize", {});
  };

  return (
    <header
      data-fullscreen={fullscreen || undefined}
      className="native-titlebar titlebar-drag absolute inset-x-0 top-0 grid shrink-0 items-center border-b"
      onDoubleClick={handleTitlebarDoubleClick}
      style={{
        zIndex: DESKTOP_Z_INDEX.chrome,
        height: "var(--titlebar-height)",
        gridTemplateColumns: layout.gridTemplateColumns,
        background: layout.background,
        borderColor: "var(--border-subtle)",
        "--desktop-menu-z": DESKTOP_Z_INDEX.popover,
        backdropFilter: "blur(34px)",
      } as React.CSSProperties}
    >
      {layout.reservesLeftControls && <div aria-hidden="true" />}
      <div className="flex h-full min-w-0 items-center gap-0 pr-2">
        <DesktopHeaderTabs />
        {status && <div className="flex min-w-0 max-w-[25%] shrink items-center">{status}</div>}
        <DesktopModeControls />
      </div>
    </header>
  );
}
