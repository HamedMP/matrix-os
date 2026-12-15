import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { RepoState, type WorkspaceRequest, type GitOperation } from "../chat.ts";
import type { Orchestrator } from "../orchestration/Orchestrator.ts";
import { repoRoot } from "./checkpoint.ts";
import { git, exec } from "./exec.ts";
import { HostError } from "./errors.ts";

async function checked(cwd: string, args: string[], message = "Could not read the Git checkout.") {
  const result = await git(cwd, args);
  if (!result.ok) throw new HostError(message);
  return result.stdout.trimEnd();
}

async function identity(root: string) {
  const entry = await stat(join(root, ".git"));
  return JSON.stringify([entry.dev, entry.ino, entry.birthtimeMs]);
}

function worktrees(raw: string) {
  return raw.split("\0\0").flatMap((block) => {
    const lines = block.split("\0");
    const path = lines[0]?.slice("worktree ".length);
    if (!path || lines.some((l) => l === "bare" || l.startsWith("prunable"))) return [];
    return [
      {
        path,
        branch: lines.find((l) => l.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length) ?? null,
      },
    ];
  });
}

export async function inspect(host: Orchestrator, root: string) {
  const [head, branch, index, staged, trees, remote, owner] = await Promise.all([
    checked(root, ["rev-parse", "--verify", "HEAD"], "Create a first commit before using these actions."),
    git(root, ["symbolic-ref", "-q", "--short", "HEAD"]),
    checked(root, ["ls-files", "-s", "-z"]),
    checked(root, ["diff", "--cached", "--name-only", "-z"]),
    checked(root, ["worktree", "list", "--porcelain", "-z"]),
    git(root, ["remote", "get-url", "--push", "--all", "origin"]),
    identity(root),
  ]);
  const name = branch.ok ? branch.stdout.trim() : null;
  const url = remote.ok ? remote.stdout.trim() : "";
  const repo = /^(?:git@github\.com:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1];
  const signed = repo && (await exec("gh", ["auth", "status", "--hostname", "github.com"], { cwd: root })).ok;
  const revision = createHash("sha256")
    .update(JSON.stringify([root, head, name, index, url, owner]))
    .digest("hex");
  return RepoState.parse({
    root,
    head,
    branch: name,
    revision,
    staged: staged.split("\0").filter(Boolean),
    worktrees: worktrees(trees),
    managed: host.sink.managed(root, owner),
    origin: !!url && !url.includes("\n"),
    github: signed ? repo : null,
  });
}

async function mutate(host: Orchestrator, state: RepoState, operation: GitOperation) {
  const { root, branch } = state;
  const command = async (args: string[], failure: string) => {
    const result = await exec("git", args, { cwd: root, timeoutMs: 30000 });
    if (!result.ok) throw new HostError(failure + " Check Git status before retrying.");
  };
  switch (operation.kind) {
    case "branch":
      await command(["switch", "-c", operation.name], "Could not create the branch.");
      return { message: "Switched to " + operation.name };
    case "commit":
      if (!state.staged.length) throw new HostError("Stage files in the terminal first.");
      await command(["commit", "-m", operation.message], "Could not commit the staged files.");
      return { message: "Committed staged changes." };
    case "push":
      if (!state.origin || !branch) throw new HostError("Choose a branch with an origin remote.");
      await command(
        ["push", "--no-follow-tags", "--set-upstream", "origin", "refs/heads/" + branch + ":refs/heads/" + branch],
        "Push failed.",
      );
      return { message: "Pushed " + branch + " to origin." };
    case "pr": {
      if (!state.github || !branch || branch.startsWith("-"))
        throw new HostError("Check your branch and GitHub CLI login.");
      const pushed = await checked(
        root,
        ["rev-parse", "--verify", "refs/remotes/origin/" + branch],
        "Push the branch first.",
      );
      if (pushed !== state.head) throw new HostError("Push the latest commit first.");
      const result = await exec(
        "gh",
        ["pr", "create", "--draft", "--fill", "--repo", "github.com/" + state.github, "--head", branch],
        { cwd: root, timeoutMs: 30000 },
      );
      if (!result.ok) throw new HostError("Could not open a draft. Check GitHub for an existing pull request.");
      const url = result.stdout.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/)?.[0];
      return { message: url ?? "Created a draft pull request." };
    }
    case "create": {
      const path = join(
        dirname(root),
        basename(root) + "-" + operation.name.replaceAll("/", "-") + "-" + randomUUID().slice(0, 8),
      );
      const base = await checked(
        root,
        ["rev-parse", "--verify", "--end-of-options", operation.base + "^{commit}"],
        "Choose a valid base branch or commit.",
      );
      await command(["worktree", "add", "-b", operation.name, path, base], "Could not create the worktree.");
      host.sink.track(path, await identity(path));
      return { message: "Created " + path, checkout: { path, branch: operation.name } };
    }
    case "remove": {
      const main = state.worktrees[0];
      if (!state.managed || !main || main.path === root || !branch)
        throw new HostError("Only a linked Matrix worktree with a branch can be removed.");
      const changes = await checked(root, ["status", "--porcelain", "-z", "--ignored", "--untracked-files=all"]);
      if (changes) throw new HostError("Move or save changes, including ignored files, before removing this worktree.");
      await checked(
        main.path,
        ["worktree", "remove", "--", root],
        "Could not remove the worktree. Check for changes or locks.",
      );
      host.sink.track(root, null);
      return { message: "Removed the checkout. The branch and conversation are saved." };
    }
  }
}

export async function repositoryAction(
  host: Orchestrator,
  cwd: string,
  input: Extract<WorkspaceRequest, { action: "git" | "repo" }>,
) {
  const root = await repoRoot(cwd);
  if (!root) throw new HostError("Choose a Git repository first.");
  if (input.action === "repo") return { action: input.action, state: await inspect(host, root) };
  return host.checkouts.exclusive(root, async () => {
    const state = await inspect(host, root);
    if (state.revision !== input.revision) throw new HostError("The checkout changed. Refresh and review it again.");
    return { action: input.action, ...(await mutate(host, state, input.operation)) };
  });
}
