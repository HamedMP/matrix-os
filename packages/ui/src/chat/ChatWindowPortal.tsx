import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Keep Chat overlays outside collapsed/clipped sidebars and inside their owning window. */
export function ChatWindowPortal({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<Element | null>(null);
  useLayoutEffect(() => { setHost(anchor.current?.closest("[data-chat-notification-host]") ?? null); }, []);
  return <><span ref={anchor} hidden />{host ? createPortal(children, host) : children}</>;
}
