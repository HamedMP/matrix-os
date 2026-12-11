"use client";

import { useState, useSyncExternalStore } from "react";
import { pushBlockedRow } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { readWebPushPermission, requestWebPush } from "./web-push";

const subscribeNever = () => () => undefined;
const serverPermission = () => "unsupported" as const;

/** 83.11 Settings · Notifications: this browser in the device list; a blocked browser gets help, not a dead toggle. */
export function WebPushSettingsRow() {
  // The server has no browser permission: it renders "unsupported" and the client corrects it after hydration.
  const browserPermission = useSyncExternalStore(subscribeNever, readWebPushPermission, serverPermission);
  const [chosen, setPermission] = useState<ReturnType<typeof readWebPushPermission> | null>(null);
  const permission = chosen ?? browserPermission;
  const blocked = pushBlockedRow(permission, "web");
  return (
    <div data-testid="web-push-settings-row" className="flex min-h-[60px] items-center justify-between gap-3 py-2">
      <span className="min-w-0">
        <span className="block text-base">This browser</span>
        <span className="block text-xs text-muted-foreground">
          {/* Permission is not delivery: no push subscription is registered yet, so never claim notifications are on. */}
          {blocked ? blocked.detail : permission === "granted" ? "Allowed in this browser. Push delivery is coming; needs-you shows in the Matrix inbox." : "Not set up yet."}
        </span>
      </span>
      {permission === "undetermined" ? (
        <Button variant="outline" className="min-h-11" onClick={() => void requestWebPush().then(setPermission)}>Turn on</Button>
      ) : null}
    </div>
  );
}
