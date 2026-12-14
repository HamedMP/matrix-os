import { Button } from "@mos/ui/components/button";
import { ChipSelect } from "@mos/ui/components/chip-select";
import { TextField } from "@mos/ui/components/text-field";
import { toast } from "@mos/ui/lib/toast";
import { Copy, GitBranch } from "lucide-react";
import { useState } from "react";

const choices = [
  { value: "branch", label: "New branch" },
  { value: "worktree", label: "New worktree" },
  { value: "commit", label: "Commit staged changes" },
  { value: "pr", label: "Draft pull request" },
];

const commandOf = (operation: string, name: string) => {
  if (operation === "commit") return "git commit";
  if (operation === "pr") return "gh pr create --draft --web";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) return null;
  return operation === "branch" ? "git switch -c " + name : "git worktree add -b " + name + " ../" + name + " HEAD";
};

export const GitCommands = ({ cwd }: { cwd: string }) => {
  const [operation, setOperation] = useState("branch");
  const [name, setName] = useState("");
  const [copying, setCopying] = useState(false);
  const command = commandOf(operation, name);
  const copy = async () => {
    if (!command || copying) return;
    setCopying(true);
    try {
      await navigator.clipboard.writeText(command);
      toast({ title: "Command copied", body: "Review and run it in the checkout terminal." });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast({ title: "Could not copy", body: "Select the command and copy it manually.", tone: "failed" });
    } finally {
      setCopying(false);
    }
  };
  return (
    <details className="shrink-0 border-b border-border px-3 py-1.5 text-small">
      <summary className="cursor-pointer">Git commands · ↵</summary>
      <div className="flex flex-col items-start gap-2 py-2">
        <ChipSelect
          label="Git command"
          options={choices.map((choice) => ({ ...choice, icon: <GitBranch /> }))}
          value={operation}
          onValueChange={setOperation}
        />
        {operation === "branch" || operation === "worktree" ? (
          <TextField label="New branch" value={name} onValueChange={setName} placeholder="fix-layout" maxLength={80} />
        ) : null}
        {command ? (
          <>
            <p className="wrap-anywhere text-muted-foreground">Run in {cwd}</p>
            <code className="select-all font-mono text-mono wrap-anywhere">{command}</code>
            <Button onClick={() => void copy()} disabled={copying}>
              <Copy />
              {copying ? "Copying…" : "Copy command · ↵"}
            </Button>
          </>
        ) : (
          <p className="text-muted-foreground">
            Start with a letter or number. Use letters, numbers, dashes or underscores.
          </p>
        )}
      </div>
    </details>
  );
};
