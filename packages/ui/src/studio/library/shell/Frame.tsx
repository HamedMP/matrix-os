"use client";

import { STUDIO_SIDEBAR_WIDTH } from "@matrix-os/contracts/studio";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { clampSidebarWidth } from "../../model/layout";

export function Frame({ collapsed, native, nativeLights, sidebarWidth, onWidthChange, frameRef, sidebar, sidebarLabel = "Library", brand, rail, children, footer }: {
  collapsed: boolean; native: boolean; nativeLights?: boolean; sidebarWidth?: number; onWidthChange?: (width: number) => void;
  frameRef: React.RefObject<HTMLDivElement | null>; sidebar: ReactNode; sidebarLabel?: string; brand: ReactNode; rail: ReactNode; children: ReactNode; footer: ReactNode;
}) {
  const [dragWidth, setDragWidth] = useState<number>();
  const [closing, setClosing] = useState(false);
  const resize = useRef<{ pointer: number; x: number; width: number } | undefined>(undefined);
  const previous = useRef(collapsed);
  const width = dragWidth ?? clampSidebarWidth(sidebarWidth ?? STUDIO_SIDEBAR_WIDTH.default);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const wasCollapsed = previous.current;
    previous.current = collapsed;
    if (!frame || wasCollapsed === collapsed) return;
    if (!collapsed || frame.ownerDocument.documentElement.dataset.stLibInput !== "pointer") {
      setClosing(false);
      return;
    }
    const card = frame.querySelector<HTMLElement>(".st-lib-work");
    const reduced = frame.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!card || typeof card.animate !== "function") return;
    const animation = card.animate(
      reduced ? [{ opacity: .8 }, { opacity: 1 }] : [
        { clipPath: `inset(-1px -1px -1px ${width + 34}px round 10px)` },
        { clipPath: "inset(-1px -1px -1px -1px round 10px)" },
      ],
      { duration: reduced ? 90 : 255, easing: "cubic-bezier(.25,.84,.27,1)" },
    );
    setClosing(true);
    function done() { setClosing(false); }
    animation.addEventListener("finish", done);
    return () => { animation.removeEventListener("finish", done); animation.cancel(); };
  }, [collapsed, frameRef, width]);

  return <div ref={frameRef} data-studio-v2 className="st-lib-shell" data-collapsed={collapsed || undefined}
    data-native={native || undefined} data-native-lights={nativeLights || undefined} data-closing={closing || undefined}
    style={{ "--st-lib-sidebar-width": `${width}px` } as CSSProperties}>
    <a className="st-lib-skip" href="#st-lib-workspace">Skip to session</a>
    <header className="st-lib-brand" data-studio-nav inert={collapsed}>{brand}</header>
    <div className="st-lib-rail" data-studio-nav inert={collapsed}>{rail}</div>
    <aside className="st-lib-sidebar ph-no-capture" data-studio-nav aria-label={sidebarLabel} inert={collapsed}>{sidebar}</aside>
    {!collapsed && onWidthChange && <div className="st-lib-sidebar-resize" role="separator" aria-label="Resize sidebar" aria-orientation="vertical"
      aria-valuemin={STUDIO_SIDEBAR_WIDTH.min} aria-valuemax={STUDIO_SIDEBAR_WIDTH.max} aria-valuenow={width} tabIndex={0}
      onPointerDown={event => {
        if (event.button !== 0) return;
        resize.current = { pointer: event.pointerId, x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = resize.current;
        if (start?.pointer === event.pointerId) setDragWidth(clampSidebarWidth(start.width + event.clientX - start.x));
      }}
      onPointerUp={event => {
        if (resize.current?.pointer !== event.pointerId) return;
        onWidthChange(clampSidebarWidth(resize.current.width + event.clientX - resize.current.x));
        resize.current = undefined;
        setDragWidth(undefined);
      }}
      onLostPointerCapture={() => { resize.current = undefined; setDragWidth(undefined); }}
      onDoubleClick={() => onWidthChange(STUDIO_SIDEBAR_WIDTH.default)}
      onKeyDown={event => {
        const next = event.key === "ArrowLeft" ? width - 16 : event.key === "ArrowRight" ? width + 16
          : event.key === "Home" ? STUDIO_SIDEBAR_WIDTH.min : event.key === "End" ? STUDIO_SIDEBAR_WIDTH.max : null;
        if (next === null) return;
        event.preventDefault();
        onWidthChange(clampSidebarWidth(next));
      }} />}
    {children}
    <footer className="st-lib-status">{footer}</footer>
  </div>;
}
