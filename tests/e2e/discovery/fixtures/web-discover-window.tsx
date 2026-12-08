import { CanvasWindow } from "../../../../shell/src/components/canvas/CanvasWindow";
import { DesktopWindow } from "../../../../shell/src/components/desktop/DesktopWindow";
import { useWindowManager, type AppWindow } from "../../../../shell/src/hooks/useWindowManager";

const noop = () => undefined;

export function WebDiscoverWindow({ presentation, width, height }: {
  presentation: "canvas" | "desktop";
  width: number;
  height: number;
}) {
  const win: AppWindow = { id: "discover", title: "Discover", path: "__discover__", x: 0, y: 0, width, height, minimized: false, zIndex: 1 };
  return (
    <div className="discover-host" style={{ width, height, position: "relative" }}>
      {presentation === "canvas" ? <CanvasWindow win={win} /> : (
        <DesktopWindow win={win} dockPosition="bottom" fullscreenWindowId={null} interacting={false}
          minimizingIds={new Set()} onAnimateMinimize={noop} onCloseWindow={noop} onDragEnd={noop}
          onDragMove={noop} onDragStart={noop} onFocusWindow={noop} onOpenWindow={noop}
          onResizeInteractionChange={noop} onToggleFullscreen={noop} />
      )}
    </div>
  );
}

useWindowManager.setState({ focusedWindowId: "discover" });
