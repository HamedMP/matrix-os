"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  getShellNotificationHostServerSnapshot,
  getShellNotificationHostSnapshot,
  subscribeShellNotificationHost,
  useDocumentBody,
} from "./shell-notification-host";
import {
  ShellNotificationStack,
} from "./ShellNotificationStack";

/**
 * Renders into the registered shell notification stack. Without one it portals
 * its own stack to <body>, so a caller inside a blurred or inert subtree (such
 * as onboarding behind the billing gate) still shows a clickable card.
 */
export function ShellNotificationPortal({ children }: { children: ReactNode }) {
  const host = useSyncExternalStore(
    subscribeShellNotificationHost,
    getShellNotificationHostSnapshot,
    getShellNotificationHostServerSnapshot,
  );
  const body = useDocumentBody();

  if (host) return createPortal(children, host);
  if (!body) return null;

  return createPortal(
    <ShellNotificationStack registerHost={false}>
      {children}
    </ShellNotificationStack>,
    body,
  );
}
