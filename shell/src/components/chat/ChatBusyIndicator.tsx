"use client";

import { useEffect, useState } from "react";
import { WorkHeader, formatWorkDuration } from "@matrix-os/ui/studio";

/**
 * "Working for 2s" under the Web transcript while a run has not reported a step yet (Figma 3b.3 Work header).
 * Studio hides it once a live tool group shows its own header (chat-transcript.css). The accessible name stays
 * fixed so screen readers aren't told every second.
 */
export function ChatBusyIndicator() {
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div role="status" aria-label="Agent is working" className="chat-busy">
      <WorkHeader label={`Working for ${formatWorkDuration(now - startedAt)}`} expanded />
    </div>
  );
}
