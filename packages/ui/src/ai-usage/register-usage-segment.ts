import { createElement } from "react";
import { registerStatusSegment } from "../studio/registry/registries.js";
import { StatusUsageSegment } from "./StatusUsageSegment.js";
import type { UsageSummaryLoader } from "./use-usage-status.js";

/** Registers the spend segment on the right of the Studio status bar, behind the lifecycle flag (spec 2792 LC-17). */
export function registerUsageStatusSegment(load: UsageSummaryLoader, onOpenUsage?: () => void): () => void {
  return registerStatusSegment({
    id: "ws15-usage-today",
    side: "right",
    order: 40,
    flag: "studio_v2_lifecycle",
    component: function UsageToday() { return createElement(StatusUsageSegment, { load, onOpenUsage }); },
  });
}
