import { useEffect, useState } from "react";
import type { ThreadView } from "../model";

export function SyncStatus({ view }: { view: ThreadView | undefined }) {
  const [waiting, setWaiting] = useState<"checking" | "reconnecting" | "offline">("checking");
  const loading = view?.status === "loading";
  useEffect(() => {
    if (!loading) return;
    const reconnect = setTimeout(() => setWaiting("reconnecting"), 800);
    const offline = setTimeout(() => setWaiting("offline"), 5000);
    return () => { clearTimeout(reconnect); clearTimeout(offline); };
  }, [loading]);
  const checkedAt = view?.status === "ready" && !view.error ? view.loadedAt : null;
  return (
    <span className="mail-status" aria-live="polite">
      {checkedAt != null ? <>Up to date <time dateTime={new Date(checkedAt).toISOString()}>{new Date(checkedAt).toLocaleTimeString()}</time></>
        : view?.status === "error" || view?.error ? "Couldn't refresh"
          : waiting === "offline" ? "Offline" : waiting === "reconnecting" ? "Reconnecting" : "Checking mail…"}
    </span>
  );
}
