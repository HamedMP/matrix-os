import { ChatError } from "@mos/client/chat";
import { type RepoState, type GitOperation, type WorkspaceReply } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { useEffect, useState, type ReactNode } from "react";
import { Confirm } from "./confirm";
import type { ChatFolder } from "./folder";
import { workspace } from "./workspace";

export function Repository({ folder, children }: { folder: ChatFolder; children: (state: RepoState) => ReactNode }) {
  const { computerId, path } = folder;
  const [result, setResult] = useState<RepoState | string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const reply = await workspace(computerId, { action: "repo", cwd: path ?? "~" });
        if (active) setResult(reply.state);
      } catch (error) {
        if (active)
          setResult(
            error instanceof ChatError
              ? error.message
              : attempt
                ? "Check the connection."
                : "Could not read the repository.",
          );
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [computerId, path, attempt]);
  if (!result) return <p role="status">Reading checkout…</p>;
  if (typeof result === "string")
    return (
      <div role="alert">
        {result}{" "}
        <Button
          onClick={() => {
            setResult(undefined);
            setAttempt(attempt + 1);
          }}
        >
          Retry ↵
        </Button>
      </div>
    );
  return children(result);
}

type GitReply = Extract<WorkspaceReply, { action: "git" }>;
export function GitConfirm({
  folder,
  state,
  operation,
  cancel,
  done,
}: {
  folder: ChatFolder;
  state: RepoState;
  operation: GitOperation;
  cancel: () => void;
  done: (reply: GitReply) => void;
}) {
  const [label, details] = description(operation, state);
  return (
    <Confirm
      label={label}
      cancel={cancel}
      run={async () => {
        const result = await workspace(folder.computerId, {
          action: "git",
          operation,
          cwd: state.root,
          revision: state.revision,
          confirmed: true,
        });
        done(result);
      }}
    >
      <p className="wrap-anywhere">{details}</p>
      <p className="text-caption wrap-anywhere text-muted-foreground">
        {state.root} · {state.branch ?? "Detached"} · {state.head.slice(0, 8)}
      </p>
    </Confirm>
  );
}
function description(operation: GitOperation, state: RepoState): [string, string] {
  switch (operation.kind) {
    case "branch":
      return ["Create branch", "Create and switch to " + operation.name + "? Uncommitted changes stay here."];
    case "commit":
      return ["Commit", "Commit “" + operation.message + "” with these staged paths? " + state.staged.join(", ")];
    case "push":
      return ["Push", "Publish commits on " + state.branch + " to origin and set it as upstream?"];
    case "pr":
      return [
        "Create draft",
        "Open a draft pull request from " + state.branch + " on " + state.github + " using commit details?",
      ];
    case "create":
      return [
        "Create worktree",
        "Create a sibling worktree on " + operation.name + " from " + operation.base + " and use it for this chat?",
      ];
    case "remove":
      return [
        "Remove worktree",
        "Remove this clean checkout? The branch and conversation stay. Chats using the folder will need it recreated.",
      ];
  }
}
