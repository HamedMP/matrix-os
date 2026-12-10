import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { dragSidebarWidth, SIDEBAR_WIDTH, sidebarWidthForKey } from "@/platform/sidebar-width";
import { useWorkspace } from "@/platform/workspace";

export const SIDEBAR_ID = "studio-sidebar";

/**
 * The drag handle on the sidebar's right edge: invisible until hovered, a 1 px accent line while
 * hovered, focused or dragged. Double-click resets to the Figma width; ←/→ move 16 px, Home/End
 * go to the bounds, Enter resets. The width lives in the workspace state, so it is saved with the window.
 */
export function SidebarResizer() {
  const width = useWorkspace((state) => state.sidebarWidth);
  const setWidth = useWorkspace((state) => state.setSidebarWidth);
  const [dragging, setDragging] = useState(false);
  const stop = useRef<(() => void) | null>(null);

  // A drag still running when the sidebar hides (⌘B mid-drag) must not leave its listeners behind.
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const handle = event.currentTarget;
    // preventDefault stops text selection but also the click's focus; focus by hand so ←/→ work after a click.
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = width;
    let frame = 0;
    let latestX = startX;
    const move = (moveEvent: PointerEvent) => {
      latestX = moveEvent.clientX;
      // One store update per frame: a fast drag fires many more pointer events than paints.
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; setWidth(dragSidebarWidth(startWidth, startX, latestX)); });
    };
    const up = () => {
      if (frame) cancelAnimationFrame(frame);
      setWidth(dragSidebarWidth(startWidth, startX, latestX));
      cleanup();
    };
    const cleanup = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      stop.current = null;
      setDragging(false);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
    stop.current = () => { if (frame) cancelAnimationFrame(frame); cleanup(); };
    setDragging(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = sidebarWidthForKey(width, event.key);
    if (next === null) return;
    event.preventDefault();
    setWidth(next);
  };

  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-controls={SIDEBAR_ID}
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_WIDTH.min}
        aria-valuemax={SIDEBAR_WIDTH.max}
        tabIndex={0}
        title="Drag to resize · double-click to reset"
        data-dragging={dragging || undefined}
        onPointerDown={onPointerDown}
        onDoubleClick={() => setWidth(SIDEBAR_WIDTH.default)}
        onKeyDown={onKeyDown}
        className="group app-no-drag absolute inset-y-0 -right-[3px] z-10 w-[7px] cursor-col-resize touch-none outline-none"
      >
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-[3px] w-px bg-brand-accent opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-hover:delay-150 group-focus-visible:opacity-100 group-data-[dragging]:opacity-100 group-data-[dragging]:delay-0"
        />
      </div>
      {/* While dragging, a glass pane keeps the cursor and stops terminals, webviews and iframes from taking the pointer. */}
      {dragging ? <div aria-hidden className="fixed inset-0 z-[70] cursor-col-resize" /> : null}
    </>
  );
}
