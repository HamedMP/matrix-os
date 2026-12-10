import { TextSearch } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { OutputSearchOverlay } from "./OutputSearch";
import { useOutputSearch } from "./store";

// Dev builds only (captures): `?outputSearch=1` opens the search, `?outputSearch=<text>` opens it on that query.
if (import.meta.env.DEV && typeof location !== "undefined" && new URLSearchParams(location.search).get("outputSearch")) {
  queueMicrotask(() => useOutputSearch.getState().setOpen(true));
}

/**
 * Search all terminal output (3c.5 `3039:6278`): one literal search over every computer's terminals
 * (`GET /api/terminal/search` on each), from ⌘K. ⌘P (find a terminal) stays the terminals feature's.
 */
export default defineFeature({
  id: "terminal-search",
  overlays: [OutputSearchOverlay],
  commands: [
    { id: "terminal-search.open", title: "Search all terminal output", group: "Terminals", icon: TextSearch, run: () => useOutputSearch.getState().setOpen(true) },
  ],
});
