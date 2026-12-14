import { BranchName, type RepoState } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { ChipSelect } from "@mos/ui/components/chip-select";
import { TextField } from "@mos/ui/components/text-field";
import { toast } from "@mos/ui/lib/toast";
import { useState } from "react";
import type { ChatFolder } from "./folder";
import { GitConfirm, Repository } from "./repo";
import { chatTab, setCheckout, type ChatTab } from "./tabs";

export function Worktrees({ folder, tab, close }: { folder: ChatFolder; tab: ChatTab; close: () => void }) {
  return (
    <Repository folder={folder}>
      {(state) => <Choose state={state} folder={folder} tab={tab} close={close} />}
    </Repository>
  );
}
function Choose({
  folder,
  tab,
  state,
  close,
}: {
  folder: ChatFolder;
  tab: ChatTab;
  state: RepoState;
  close: () => void;
}) {
  const [branch, setBranch] = useState("");
  const [base, setBase] = useState("HEAD");
  const [review, setReview] = useState<"create" | "remove" | null>(null);
  const select = (checkout: ChatTab["checkout"]) => {
    const current = chatTab(tab.id);
    if (
      current?.computerId === tab.computerId &&
      current.projectId === tab.projectId &&
      current.spaceId === tab.spaceId &&
      !current.sessionId
    )
      setCheckout(tab.id, checkout);
    close();
  };
  if (review)
    return (
      <GitConfirm
        folder={folder}
        state={state}
        operation={review === "create" ? { kind: "create", name: branch, base } : { kind: "remove" }}
        cancel={() => setReview(null)}
        done={(reply) => {
          toast({ title: "Worktree", body: reply.message });
          select(reply.checkout ?? null);
        }}
      />
    );
  return (
    <>
      <ChipSelect
        label="Existing worktrees"
        options={state.worktrees.map((tree, i) => ({
          value: tree.path,
          label: (i === 0 ? "Root" : "Worktree") + " · " + (tree.branch ?? tree.path),
          hint: tree.path,
        }))}
        value={state.root}
        onValueChange={(value) => {
          const chosen = state.worktrees.find((t) => t.path === value);
          if (chosen) select(chosen);
        }}
      />
      <TextField label="New branch" value={branch} placeholder="fix-layout" onValueChange={setBranch} maxLength={120} />
      <TextField label="From base" value={base} onValueChange={setBase} maxLength={120} />
      <div className="flex flex-wrap gap-1">
        <Button
          disabled={!BranchName.safeParse(branch).success || !BranchName.safeParse(base).success}
          onClick={() => setReview("create")}
        >
          New worktree ↵
        </Button>
        {state.managed ? <Button onClick={() => setReview("remove")}>Remove worktree ↵</Button> : null}
      </div>
    </>
  );
}
