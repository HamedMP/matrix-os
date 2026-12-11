import type { TreeSession } from "../model/session-tree.js";

export function sidebarSessionDetail({ title, status, agentSessionTitle, currentAction, git }: Pick<TreeSession,
  "title" | "status" | "agentSessionTitle" | "currentAction" | "git">) {
  const action = status === "working" || status === "needs-you" ? currentAction : undefined;
  const topic = agentSessionTitle === title ? undefined : agentSessionTitle;
  const checkout = git?.checkout;
  const worktree = checkout && checkout.root !== checkout.repositoryRoot ? checkout.root.split("/").at(-1) : undefined;
  const branch = git?.branch ?? (checkout ? "Detached HEAD" : undefined);
  const detail = [topic, action?.text, worktree === branch ? undefined : worktree, branch].filter(Boolean).join(" · ");
  return { detail, action };
}
