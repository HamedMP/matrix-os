import { CircleAlert, CloudOff, RotateCw } from "lucide-react";
import { Button } from "../Button.js";
import { EmptyState } from "../studio/shell/EmptyState.js";

/** A Simple page that couldn't load: icon, headline, what to do, and Retry (UX guide empty states). */
export function SimpleLoadError({ what, offline, onRetry }: { what: string; offline: boolean; onRetry: () => void }) {
  return (
    <div className="sm-page">
      <EmptyState
        icon={offline ? CloudOff : CircleAlert}
        title={offline ? "You’re offline" : `${what} didn’t load`}
        description={offline ? "Reconnect to the internet, then try again." : "Something went wrong on our side. Try again in a moment."}
        actions={<Button tone="studio" variant="outline" onClick={onRetry}><RotateCw size={14} aria-hidden /> Retry</Button>}
      />
    </div>
  );
}
