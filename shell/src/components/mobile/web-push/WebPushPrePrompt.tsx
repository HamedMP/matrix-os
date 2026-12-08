"use client";

import { useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { rememberDismissed, requestWebPush, shouldShowWebPushPrompt } from "./web-push";

const subscribeNever = () => () => undefined;

/** 83.10 Web Push opt-in: our pre-prompt explains why before the browser asks. */
export function WebPushPrePrompt({ agentStarted, needsYouNow }: { agentStarted: boolean; needsYouNow: boolean }) {
  const [now] = useState(() => Date.now());
  const [closed, setClosed] = useState(false);
  // Browser permission and the dismissal live only in the browser: render nothing on the server.
  const inBrowser = useSyncExternalStore(subscribeNever, () => true, () => false);
  if (!inBrowser || closed || !shouldShowWebPushPrompt({ agentStarted, needsYouNow, now })) return null;
  return (
    <section aria-label="Get pinged when an agent needs you" data-testid="web-push-preprompt" className="pointer-events-auto mx-4 mb-3 rounded-[14px] border border-border bg-background p-4 shadow-md">
      <p className="font-semibold">Get pinged when an agent needs you</p>
      {/* Asks for browser permission only: push delivery to the browser is not wired yet, so promise nothing more. */}
      <p className="mt-1 text-sm text-muted-foreground">
        Allow notifications for this browser now, so Matrix can ping you here once browser alerts arrive. Until then, needs-you shows in the Matrix inbox.
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" className="min-h-11" onClick={() => { rememberDismissed(Date.now()); setClosed(true); }}>Not now</Button>
        <Button className="min-h-11" onClick={() => { setClosed(true); void requestWebPush(); }}>Allow notifications</Button>
      </div>
    </section>
  );
}
