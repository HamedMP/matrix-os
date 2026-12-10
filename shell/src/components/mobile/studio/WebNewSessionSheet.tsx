"use client";

import { useState } from "react";
import { SPAWN_HARNESSES } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Textarea } from "@/components/ui/textarea";
import { TerminalAgentLogo } from "@/components/terminal/TerminalAgentLogo";
import { WebSegmented } from "./WebSegmented";

export type WebNewSessionKind = "agent" | "terminal" | "chat";
export type WebNewSessionHarness = (typeof SPAWN_HARNESSES)[number];

export interface WebNewSessionChoice {
  kind: WebNewSessionKind;
  harness: WebNewSessionHarness;
  /** Agent only; empty means the agent waits for its first message. */
  task: string;
}

const KINDS: { id: WebNewSessionKind; label: string }[] = [
  { id: "agent", label: "Agent" },
  { id: "terminal", label: "Terminal" },
  { id: "chat", label: "Chat" },
];

const HARNESS_LABELS: Record<WebNewSessionHarness, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi" };

/**
 * M2.11 New session sheet (`3216:2170`) on Web Mobile, matching Native: Agent,
 * Terminal or Chat; where; which agent and its task; Start on the computer.
 * A Web page starts sessions on its own computer, so Where is that computer.
 */
export function WebNewSessionSheet({ open, computerLabel, busy, error, onOpenChange, onStart }: {
  open: boolean;
  computerLabel: string;
  busy: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onStart: (choice: WebNewSessionChoice) => void;
}) {
  const [kind, setKind] = useState<WebNewSessionKind>("agent");
  const [harness, setHarness] = useState<WebNewSessionHarness>("claude");
  const [task, setTask] = useState("");
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent aria-label="New session">
        <DrawerHeader className="text-left">
          <DrawerTitle>New session</DrawerTitle>
          <DrawerDescription>Same options as New session on the desktop</DrawerDescription>
        </DrawerHeader>
        <div className="flex flex-col gap-3 overflow-y-auto px-5 pb-5">
          <WebSegmented label="Session kind" options={KINDS} selected={kind} onSelect={setKind} />
          <p className="text-xs font-medium text-muted-foreground">Where</p>
          <div className="flex min-h-[52px] items-center justify-between rounded-[12px] border px-3">
            <span className="truncate font-semibold">{computerLabel}</span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <span aria-hidden="true" className="size-2 rounded-full bg-emerald-500" />
              Online
            </span>
          </div>
          {kind === "agent" ? (
            <>
              <p className="text-xs font-medium text-muted-foreground">Agent</p>
              <div role="radiogroup" aria-label="Agent" className="flex flex-wrap gap-2">
                {SPAWN_HARNESSES.map((id) => {
                  const checked = harness === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      onClick={() => setHarness(id)}
                      className={`flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-sm font-medium ${checked ? "border-foreground bg-secondary" : ""}`}
                    >
                      <TerminalAgentLogo agent={id} compact />
                      {HARNESS_LABELS[id]}
                    </button>
                  );
                })}
              </div>
              <Textarea aria-label="Task" value={task} onChange={(event) => setTask(event.target.value)} maxLength={8_000} placeholder="What should it do?" className="min-h-20" />
            </>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button className="min-h-11 w-full" disabled={busy} onClick={() => onStart({ kind, harness, task: task.trim() })}>
            {`Start on ${computerLabel}`}
          </Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
