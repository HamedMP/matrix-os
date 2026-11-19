"use client";

import { useEffect, useState } from "react";
import { createFixtureMessageBoardClient, FixtureControls, MessageBoard } from "@matrix-os/ui/message-board";

/**
 * Message Board built-in (spec 2700). Prototype: each window owns an
 * in-memory fixture client until the `/api/board` routes exist.
 */
export function MessageBoardApp() {
  const [fixture] = useState(() => createFixtureMessageBoardClient());
  // start() returns stop(), so a Strict Mode remount restarts the timers.
  useEffect(() => fixture.start(), [fixture]);
  return <div className="h-full overflow-hidden">
    <MessageBoard client={fixture.client} headerAccessory={<FixtureControls fixture={fixture} />} />
  </div>;
}
