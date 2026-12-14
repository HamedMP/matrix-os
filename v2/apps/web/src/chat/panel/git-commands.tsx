import { BranchName, type RepoState, type GitOperation } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { ChipSelect } from "@mos/ui/components/chip-select";
import { TextField } from "@mos/ui/components/text-field";
import { toast } from "@mos/ui/lib/toast";
import { useState } from "react";
import type { ChatFolder } from "../folder";
import { GitConfirm, Repository } from "../repo";

type Props = { folder: ChatFolder; refresh: () => void };
export const GitCommands = ({ folder, refresh }: Props) => {
  const [open, setOpen] = useState(false);
  if (!window.matrixDesktop) return null;
  return (
    <div className="flex max-h-80 shrink-0 flex-col items-start gap-2 overflow-y-auto border-b border-border px-3 py-1.5 text-small">
      <Button variant="ghost" onClick={() => setOpen(!open)}>
        {open ? "Close Git actions ↵" : "Git actions ↵"}
      </Button>
      {open ? (
        <Repository folder={folder}>
          {(state) => <Actions state={state} folder={folder} refresh={refresh} />}
        </Repository>
      ) : null}
    </div>
  );
};

function Actions({ state, folder, refresh }: Props & { state: RepoState }) {
  const [choice, setChoice] = useState("branch");
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<GitOperation | null>(null);
  const submit = () => {
    if (choice === "branch") setPending({ kind: "branch", name: value });
    else if (choice === "commit") setPending({ kind: "commit", message: value });
    else if (choice === "push" || choice === "pr" || choice === "remove") setPending({ kind: choice });
  };
  if (pending)
    return (
      <GitConfirm
        state={state}
        folder={folder}
        operation={pending}
        cancel={() => setPending(null)}
        done={(result) => {
          toast({ title: "Git", body: result.message });
          refresh();
        }}
      />
    );
  const options = [
    { value: "branch", label: "New branch" },
    {
      value: "commit",
      label: "Commit staged changes",
      disabled: !state.staged.length,
      hint: state.staged.length ? String(state.staged.length) : "Stage files first",
    },
    { value: "push", label: "Push to origin", disabled: !state.origin || !state.branch },
    ...(state.github && state.branch ? [{ value: "pr", label: "Draft pull request" }] : []),
    ...(state.managed ? [{ value: "remove", label: "Remove worktree" }] : []),
  ];
  const valid = choice === "branch" ? BranchName.safeParse(value).success : choice !== "commit" || !!value.trim();
  return (
    <>
      <ChipSelect
        label="Git action"
        options={options}
        value={choice}
        onValueChange={(next) => {
          setChoice(next);
          setValue("");
        }}
      />
      {choice === "branch" || choice === "commit" ? (
        <TextField
          label={choice === "branch" ? "New branch" : "Commit message"}
          value={value}
          onValueChange={setValue}
          maxLength={choice === "branch" ? 120 : 500}
          onKeyDown={(event) => {
            if (event.key === "Enter" && valid && !event.nativeEvent.isComposing) submit();
          }}
        />
      ) : null}
      <Button disabled={!valid} onClick={submit}>
        Review ↵
      </Button>
    </>
  );
}
