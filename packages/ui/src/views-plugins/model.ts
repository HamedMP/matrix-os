import type { ViewSummary } from "@matrix-os/contracts/view-registry";

/** "Built-in", or "<publisher> · v<version> · N permissions" (a label never hides an empty target). */
export function viewDetailLine(view: ViewSummary): string {
  if (view.tier === "builtin") return "Built-in";
  const count = view.permissions.length;
  const permissions = view.tier === "sandboxed" ? ` · ${count} permission${count === 1 ? "" : "s"}` : "";
  const status = view.state === "update_available" ? "update available" : view.state === "crashed" ? "crashed" : "up to date";
  return `${view.publisher}${view.publisherVerified && view.tier !== "first_party" ? " (verified)" : ""} · v${view.version}${permissions} · ${status}`;
}

