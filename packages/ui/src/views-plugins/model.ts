import type { ViewInstallPreview, ViewSummary } from "@matrix-os/contracts/view-registry";

const KILL_REASON_COPY: Record<NonNullable<ViewSummary["killReason"]>, string> = {
  security: "a security problem",
  abuse: "abuse",
  broken: "it no longer works",
  policy: "a policy violation",
};

/** "Built-in", or "<publisher> · v<version> · N permissions" (a label never hides an empty target). */
export function viewDetailLine(view: ViewSummary): string {
  if (view.tier === "builtin") return "Built-in";
  const count = view.permissions.length;
  const permissions = view.tier === "sandboxed" ? ` · ${count} permission${count === 1 ? "" : "s"}` : "";
  const status = view.state === "killed" ? `stopped by Matrix (${KILL_REASON_COPY[view.killReason ?? "policy"]})`
    : view.state === "update_available" ? "update available" : view.state === "crashed" ? "crashed" : "up to date";
  return `${view.publisher}${view.publisherVerified && view.tier !== "first_party" ? " (verified)" : ""} · v${view.version}${permissions} · ${status}`;
}


/** Ordinary permissions start on; risky ones start off, and Matrix still asks at first use. */
export function initialScopes(preview: ViewInstallPreview): string[] {
  return preview.permissions.filter((permission) => !permission.risky).map((permission) => permission.scope);
}
