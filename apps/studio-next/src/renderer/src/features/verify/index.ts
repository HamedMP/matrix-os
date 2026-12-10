import { ListChecks, Search } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { SearchPanel } from "./SearchPanel";
import { TestsPanel } from "./TestsPanel";

/**
 * Verify in Studio (Phase 1 step 7): right panels for project search (3b.14) and Tests & CI (3h.3).
 * Files (3b.6) is the files feature's panel. No rail item: the panels open from ⌘K and the panel switcher.
 */
export default defineFeature({
  id: "verify",
  rightPanels: [
    { id: "verify.search", title: "Search", component: SearchPanel },
    { id: "verify.tests", title: "Tests & CI", component: TestsPanel },
  ],
  commands: [
    { id: "verify.search", title: "Search in files", group: "Verify", icon: Search, run: (ctx) => ctx.toggleRightPanel("verify.search") },
    { id: "verify.tests", title: "Tests & CI", group: "Verify", icon: ListChecks, run: (ctx) => ctx.toggleRightPanel("verify.tests") },
  ],
});
