import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Keep Chat overlays outside collapsed/clipped sidebars and inside their owning window. */
export function ChatWindowPortal({ children }: { children: ReactNode | ((host: HTMLElement | null) => ReactNode) }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>();
  useLayoutEffect(() => { setHost(anchor.current?.closest<HTMLElement>("[data-chat-notification-host]") ?? null); }, []);
  const content = typeof children === "function" ? host === undefined ? null : children(host) : children;
  return <><span ref={anchor} hidden />{host ? createPortal(content, host) : content}</>;
}
