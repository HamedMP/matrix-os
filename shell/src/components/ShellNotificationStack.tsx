"use client";

import type { ReactNode } from "react";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { SHELL_NOTIFICATION_STACK_ID, setShellNotificationHost } from "./shell-notification-host";

const PLACEMENT_CLASS = {
  shell: "pointer-events-none fixed right-3 top-[calc(env(safe-area-inset-top)+0.75rem)] flex w-[calc(100vw-1.5rem)] max-w-[min(92vw,560px)] flex-col items-end gap-2 md:top-9",
  /** Studio: Toast `3032:319` sits bottom-right above the status bar (`.st-toast-stack`). */
  studio: "st-toast-stack items-end",
} as const;

export function ShellNotificationStack({
  children,
  registerHost = true,
  placement = "shell",
}: {
  children?: ReactNode;
  registerHost?: boolean;
  placement?: keyof typeof PLACEMENT_CLASS;
}) {
  return (
    <div
      ref={registerHost ? setShellNotificationHost : undefined}
      id={registerHost ? SHELL_NOTIFICATION_STACK_ID : undefined}
      data-testid="shell-notification-stack"
      className={PLACEMENT_CLASS[placement]}
      style={{ zIndex: SHELL_Z_INDEX.notifications }}
    >
      {children}
    </div>
  );
}
