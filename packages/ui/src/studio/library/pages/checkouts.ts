import type { StudioCheckoutGit } from "@matrix-os/contracts/studio";

export interface CheckoutLocation {
  id: string;
  computerId: string;
  kind: "root" | "worktree" | "checkout";
  path: string;
  branch: string | null;
}

export function worktrees<T extends CheckoutLocation>(locations: readonly T[], computerId: string): T[] {
  return locations.filter((entry) => entry.computerId === computerId && entry.kind === "worktree");
}

export function checkout<T extends CheckoutLocation>(locations: readonly T[], computerId: string): T | undefined {
  return locations.find((entry) => entry.computerId === computerId && entry.kind === "root");
}

export function resolveTarget<T extends CheckoutLocation>(locations: readonly T[], computerId: string, target = "root"): T | undefined {
  return target === "root" ? checkout(locations, computerId)
    : locations.find((entry) => entry.computerId === computerId && entry.id === target);
}

export function branchError(locations: readonly CheckoutLocation[], computerId: string, name: string) {
  if (!checkout(locations, computerId)) return "Choose a project on a connected computer.";
  if (!name.trim()) return "Enter a branch name.";
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(name) || name.includes("..") || name === "HEAD"
    || name.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"))) {
    return "Use a branch name like feature/sidebar.";
  }
  const branches = locations.filter((entry) => entry.computerId === computerId).map((entry) => entry.branch);
  if (branches.includes(name)) return "Already checked out. Select the existing folder.";
  if (branches.some((branch) => branch && (branch.startsWith(name + "/") || name.startsWith(branch + "/")))) {
    return "This name conflicts with another checkout.";
  }
  return "";
}

export function checkoutStatus(git?: StudioCheckoutGit) {
  if (!git || git.status === "unavailable") return "Status unavailable";
  if (git.status === "not_git") return "No Git repository";
  return [
    git.ahead ? `↑${git.ahead} ahead` : "",
    git.behind ? `↓${git.behind} behind` : "",
    git.status === "dirty" ? "Changes" : "",
  ].filter(Boolean).join(" · ") || (git.ahead === 0 && git.behind === 0 ? "Up to date" : "Clean");
}
