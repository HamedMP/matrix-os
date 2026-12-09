import type { SpawnHarness } from "@matrix-os/contracts/agents-orchestration";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import { useEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { Button, Dialog, Field, Input, Select, Textarea } from "@matrix-os/studio-ui";
import { openAgentTerminal } from "./RunningTab";
import { useAgentsView } from "./store";

type Harness = Exclude<SpawnHarness, "shell"> | "shell";
const HARNESSES: ReadonlyArray<{ value: Harness; label: string }> = [
  { value: "claude", label: "Claude Code" },
  { value: "codex", label: "Codex" },
  { value: "opencode", label: "OpenCode" },
  { value: "pi", label: "Pi" },
  { value: "agy", label: "Antigravity" },
  { value: "hermes", label: "Hermes" },
  { value: "shell", label: "Shell" },
];

/** A pane name from the task: "Fix flaky reconnect test" -> "fix-flaky-reconnect". */
export function nameFromTask(task: string): string {
  const words = task.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter(Boolean).slice(0, 3);
  return words.join("-").slice(0, 40) || "agent";
}

const requestId = () => crypto.randomUUID().replaceAll("-", "");

/**
 * New agent: a harness on a computer with a task (`agents.spawn`, SPN-1). The agent starts in its own
 * terminal tab on that computer and keeps running when Studio closes.
 */
export function NewAgentDialog() {
  const client = useClient();
  const { computers } = useComputers();
  const { open, computer: wanted, task: preset } = useAgentsView((state) => state.newAgent);
  const close = useAgentsView((state) => state.closeNewAgent);
  const [task, setTask] = useState("");
  const [name, setName] = useState("");
  const [harness, setHarness] = useState<Harness>("claude");
  const [slot, setSlot] = useState("primary");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTask(preset);
    setName("");
    setError(null);
    setSlot(wanted ?? computers.find((candidate) => candidate.health === "online")?.slot ?? computers[0]?.slot ?? "primary");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset once per open.
  }, [open]);

  const options = (computers.length ? computers : [{ slot: "primary", label: "Main computer", health: "online" as const, identity: { emoji: "🐇" } }])
    .map((computer) => ({ value: computer.slot, label: `${computer.identity.emoji} ${computer.label}`, ...(computer.health !== "online" ? { hint: computer.health } : {}) }));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const finalName = (name.trim() || nameFromTask(task)).slice(0, 64);
      const result = await client.computer(slot).agents.spawn({
        target: "tab", harness, name: finalName, ...(task.trim() ? { task: task.trim() } : {}),
        background: false, lifetime: "outlive", keep: true, pinSide: false, clientRequestId: requestId(),
      });
      close();
      shellContext(client).notify({ tone: "success", title: `${finalName} started`, body: computers.find((c) => c.slot === slot)?.label ?? "Main computer" });
      openAgentTerminal(client, { slot, workspaceId: result.node.workspaceId, tabId: result.node.tabId, title: result.node.name });
    } catch (failure: unknown) {
      console.warn("[agents] spawn failed", failure instanceof Error ? failure.name : "UnknownError");
      setError(isMatrixClientError(failure) ? clientErrorMessage(failure.code) : "Couldn't start the agent. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} title="New agent" width={560}
      footer={<>
        <span className="min-w-0 flex-1" />
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={() => void start()}>{busy ? "Starting…" : "Start agent"}</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <Field label="What to do">
          {(id) => <Textarea id={id} rows={4} value={task} maxLength={8000} placeholder="Fix the flaky reconnect test and open a PR" onChange={(event) => setTask(event.target.value)} />}
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Agent">{() => <Select<Harness> label="Agent" value={harness} onChange={setHarness} options={HARNESSES} className="w-full" />}</Field>
          <Field label="Run on">{() => <Select label="Run on" value={slot} onChange={setSlot} options={options} className="w-full" />}</Field>
          <Field label="Name">{(id) => <Input id={id} value={name} maxLength={64} placeholder={nameFromTask(task)} onChange={(event) => setName(event.target.value)} />}</Field>
        </div>
        {error ? <p role="alert" className="type-small m-0 text-tint-text-failed">{error}</p> : null}
      </div>
    </Dialog>
  );
}
