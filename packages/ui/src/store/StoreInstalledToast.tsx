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
  onUndo?(launchPath: string): Promise<void>;
  onDismiss(): void;
}) {
  const [undoing, setUndoing] = useState(false);
  useEffect(() => {
    if (undoing) return;
    const timer = setTimeout(onDismiss, STORE_UNDO_MS);
    return () => clearTimeout(timer);
  }, [announcement.id, undoing, onDismiss]);
  const title = `${announcement.name} ${announcement.placement ? PLACED[announcement.placement] : "is installed"}`;
  const undo = announcement.placement ? onUndo : undefined;
  return (
    <div className="mxst-installed-toast" role="status" aria-label={title}>
      <StoreAppIcon src={announcement.iconUrl} name={announcement.name} size={20} />
      <span className="mxst-installed-toast__text">
        <strong>{title}</strong>
        <span className="mxst-muted">Installed from the Matrix Store</span>
      </span>
      {undo ? (
        <Button variant="ghost" size="sm" disabled={undoing} aria-busy={undoing || undefined} onClick={() => {
          setUndoing(true);
          undo(announcement.launchPath).then(onDismiss, (error: unknown) => {
            console.warn("[store] removing the Desktop placement failed", error instanceof Error ? error.name : "UnknownError");
            setUndoing(false);
          });
        }}>Undo</Button>
      ) : null}
    </div>
  );
}
