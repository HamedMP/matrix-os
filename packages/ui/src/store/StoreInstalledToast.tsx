import { useEffect, useState } from "react";
import { STORE_UNDO_MS } from "@matrix-os/contracts/store";
import { StoreAppIcon } from "./StoreParts.js";
import type { StoreAppPlacement } from "./store-port.js";
import { Button } from "../Button.js";

export interface StoreInstalledAnnouncement {
  /** One announcement per finished install job. */
  id: string;
  name: string;
  launchPath: string;
  iconUrl: string;
  /** Where the host placed the icon; null when it placed nothing (or could not). */
  placement: StoreAppPlacement | null;
}

const PLACED: Record<StoreAppPlacement, string> = { desktop: "is on your Desktop", canvas: "is on your Canvas" };

/**
 * Figma 79.9 / R-IN-12: "<app> is on your Desktop · Installed from the Matrix Store", top right, for
 * 5 s. It names only a placement the host confirmed ("is installed" otherwise), and Undo removes
 * only that placement, offered when there is one and the host can remove it.
 */
export function StoreInstalledToast({ announcement, onUndo, onDismiss }: {
  announcement: StoreInstalledAnnouncement;
  onUndo?(launchPath: string, placement: StoreAppPlacement): Promise<void>;
  onDismiss(announcementId: string): void;
}) {
  const [undoState, setUndoState] = useState<"ready" | "removing" | "failed">("ready");
  const { id, launchPath, placement } = announcement;
  useEffect(() => {
    if (undoState !== "ready") return;
    const timer = setTimeout(() => onDismiss(id), STORE_UNDO_MS);
    return () => clearTimeout(timer);
  }, [id, undoState, onDismiss]);
  const title = `${announcement.name} ${placement ? PLACED[placement] : "is installed"}`;
  const removing = undoState === "removing";
  const failed = undoState === "failed";
  return (
    <div className="mxst-installed-toast" role="status" aria-label={title}>
      <StoreAppIcon src={announcement.iconUrl} name={announcement.name} size={20} />
      <span className="mxst-installed-toast__text">
        <strong>{title}</strong>
        <span className="mxst-muted">Installed from the Matrix Store</span>
        {failed ? <span role="alert">Couldn't remove the app icon. Try again.</span> : null}
      </span>
      {placement && onUndo ? (
        <Button variant="ghost" size="sm" disabled={removing} aria-busy={removing || undefined} onClick={async () => {
          setUndoState("removing");
          try {
            await onUndo(launchPath, placement);
            onDismiss(id);
          } catch (error: unknown) {
            console.warn("[store] removing the placement failed", error instanceof Error ? error.name : "UnknownError");
            setUndoState("failed");
          }
        }}>Undo</Button>
      ) : null}
      {failed ? <Button variant="ghost" size="sm" onClick={() => onDismiss(id)}>Dismiss</Button> : null}
    </div>
  );
}
