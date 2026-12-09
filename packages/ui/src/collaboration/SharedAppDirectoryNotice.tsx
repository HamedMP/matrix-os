import { Button } from "../Button.js";
import type { SharedAppDirectoryControls } from "./useSharedAppDirectory.js";

export function SharedAppDirectoryNotice({ directory }: { directory: SharedAppDirectoryControls }) {
  if (!directory.unavailable && !directory.hasMore && !directory.hasEarlier && !directory.loading) return null;
  return <div role="status" className="mx-4 my-2 flex flex-wrap items-center justify-center gap-3 rounded-lg border bg-background px-3 py-2 text-sm text-foreground">
    {directory.loading && !directory.hasMore ? <span>Loading shared apps…</span> : null}
    {directory.unavailable ? <><span>Shared apps unavailable</span>
      <Button variant="ghost" size="sm" onClick={directory.retry} disabled={directory.loading}>Retry</Button></> : null}
    {directory.hasEarlier ? <><span>Showing part of the shared apps list.</span>
      <Button variant="ghost" size="sm" onClick={directory.restart}>Show first shared apps</Button></> : null}
    {directory.hasMore ? <Button variant="ghost" size="sm" onClick={directory.loadMore} disabled={directory.loading}>
      {directory.loading ? "Loading shared apps…" : "Load more shared apps"}
    </Button> : null}
  </div>;
}
