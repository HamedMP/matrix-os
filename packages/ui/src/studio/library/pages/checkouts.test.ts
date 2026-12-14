import { expect, test } from "vitest";
import { branchError, checkout, checkoutStatus, resolveTarget, worktrees } from "./checkouts.js";

const locations = [
  { id: "local-root", computerId: "local", kind: "root", path: "/code/matrix", branch: "main" },
  { id: "feature", computerId: "local", kind: "worktree", path: "/code/feature", branch: "feature/nav" },
  { id: "team-root", computerId: "team", kind: "root", path: "projects/matrix", branch: "main" },
] as const;

test("chat and agent can launch in the same worktree without changing the root or other computer", () => {
  const agent = resolveTarget(locations, "local", "feature");
  const chat = resolveTarget(locations, "local", "feature");
  expect(agent?.path).toBe("/code/feature");
  expect(chat).toBe(agent);
  expect(checkout(locations, "local")?.path).toBe("/code/matrix");
  expect(checkout(locations, "team")?.path).toBe("projects/matrix");
  expect(worktrees(locations, "team")).toEqual([]);
  expect(resolveTarget(locations, "team", "feature")).toBeUndefined();
  expect(resolveTarget(locations, "missing")).toBeUndefined();
});

test("invalid or conflicting branch names keep the launch uncommitted", () => {
  for (const name of ["", "../tmp", "-bad", "x..y", "x.lock", "a b", "main", "feature", "feature/nav/details", "HEAD"]) {
    expect(branchError(locations, "local", name)).toBeTruthy();
  }
  expect(branchError(locations, "local", "fix/reconnect")).toBe("");
  expect(branchError(locations, "missing", "fix/reconnect")).toBeTruthy();
  expect(worktrees(locations, "local")).toHaveLength(1);
});

test("checkout status displays real divergence and an unknown state", () => {
  expect(checkoutStatus({ status: "dirty", branch: "main", ahead: 2, behind: 1 })).toBe("↑2 ahead · ↓1 behind · Changes");
  expect(checkoutStatus({ status: "clean", branch: "main", ahead: null, behind: null })).toBe("Clean");
  expect(checkoutStatus()).toBe("Status unavailable");
});
