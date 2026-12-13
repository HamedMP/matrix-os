import { Button } from "../../Button.js";
import type { LibraryState } from "./LibraryContext.js";

export function LibrarySpaceNotice({ lib }: { lib: LibraryState }) {
  if (lib.temporarySpaces)
    return (
      <p role="status" className="st-space-window-note">
        This window only · Clears on reload
      </p>
    );
  if (lib.spacesState !== "unavailable") return null;
  return (
    <>
      <div className="st-library-notice">
        <span role="status">Spaces unavailable</span>
        {lib.retrySpaces && (
          <Button tone="studio" variant="ghost" size="sm" onClick={lib.retrySpaces}>
            Retry
          </Button>
        )}
      </div>
      {lib.startTemporarySpaces && (
        <div className="st-space-window-note">
          <Button tone="studio" variant="outline" size="sm" onClick={lib.startTemporarySpaces}>
            Use temporary Spaces
          </Button>
          <div>Only in this window. Cleared on reload or when you leave Studio.</div>
        </div>
      )}
    </>
  );
}
