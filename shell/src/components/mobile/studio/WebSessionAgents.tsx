"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  SPAWN_HARNESSES,
  blockedChildItems,
  childBlockedLabel,
  childrenSheetView,
  steerModes,
  type AgentNode,
  type MergedInboxItem,
  type SteerMode,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { WebApprovalCard } from "./InboxTab";
import type { useWebDecide } from "./use-web-mobile-data";
import { WebFeatureUnsupportedError, spawnWebAgent } from "./web-mobile-data";
import { broadcastToChildren, readSessionAgents, steerNode } from "./web-mobile-reach";
import { WebSegmented } from "./WebSegmented";

const POLL_MS = 5_000;

type Sheet = "steer" | "spawn" | "children" | null;

/**
 * M3.7 Steer, M3.8 Spawn, M3.9 Children and M3.10 Child blocked on the Web
 * Mobile session screen, as Native Mobile draws them. Hidden on a computer
 * without the agents API; Steer needs an agent node (a plain shell has none).
 */
export function WebSessionAgents({ computer, sessionId, name, needsYou, decisions, now, onOpenChild }: {
  computer: StudioComputer;
  sessionId: string;
  name: string;
  /** The merged Inbox, where a blocked child's request lives. */
  needsYou: readonly MergedInboxItem[];
  decisions: ReturnType<typeof useWebDecide>;
  now: number;
  onOpenChild: (computerId: string, sessionRef: string) => void;
}) {
  const agents = useQuery({
    queryKey: ["web-mobile-session-agents", computer.id, sessionId],
    queryFn: () => readSessionAgents(computer, sessionId),
    refetchInterval: POLL_MS,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  const [sheet, setSheet] = useState<Sheet>(null);
  const [steerMode, setSteerMode] = useState<SteerMode>("now");
  const [notice, setNotice] = useState<string | null>(null);
  if (!agents.data) return null;
  const { nodeId, children } = agents.data;
  const openChild = (child: AgentNode) => {
    if (child.sessionRef) onOpenChild(child.where.computerId ?? computer.id, child.sessionRef);
  };
  const blocked = blockedChildItems(children, needsYou, computer.id);
  const running = children.some((child) => child.status !== "done" && child.status !== "failed");
  const close = (open: boolean) => { if (!open) setSheet(null); };

  return (
    <div data-testid="web-session-agents" className="flex flex-col gap-2 px-4 py-2">
      <div className="flex flex-wrap gap-2">
        {nodeId ? <Button variant="outline" size="sm" className="min-h-9" onClick={() => { setSteerMode("now"); setSheet("steer"); }}>Steer</Button> : null}
        <Button variant="outline" size="sm" className="min-h-9" onClick={() => setSheet("spawn")}>Spawn…</Button>
        {children.length > 0 ? <Button variant="outline" size="sm" className="min-h-9" onClick={() => setSheet("children")}>{`Children · ${children.length}`}</Button> : null}
      </div>
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
      {blocked.map(({ child, item }) => (
        <div key={item.id} data-testid="web-child-blocked" className="flex flex-col gap-1">
          <p className="text-xs text-muted-foreground">{childBlockedLabel(child, name)}</p>
          <button type="button" className="text-left font-medium" onClick={() => openChild(child)}>{item.title}</button>
          {item.approval ? (
            <WebApprovalCard
              item={item}
              busy={decisions.viewOf(item)?.phase === "sending"}
              offline={false}
              now={now}
              onDecide={(option) => void decisions.decide(item, option)}
            />
          ) : null}
        </div>
      ))}
      <SteerDrawer
        open={sheet === "steer"}
        onOpenChange={close}
        name={name}
        childNodes={children}
        initialMode={steerMode}
        onSend={async (text, mode) => {
          if (mode === "all") await broadcastToChildren(computer, children, text);
          else if (nodeId) await steerNode(computer, nodeId, text);
          setSheet(null);
          setNotice(mode === "all" ? "Sent to the children. Each reads it at its next step." : "Sent. The agent reads it at its next step.");
        }}
      />
      <SpawnDrawer
        open={sheet === "spawn"}
        onOpenChange={close}
        onSpawn={async (harness, task) => {
          await spawnWebAgent(computer.baseUrl, { harness, task, name: `${name}-child`.slice(0, 64), ...(nodeId ? { parentNodeId: nodeId } : {}) });
          setSheet(null);
          setNotice("Spawned. It shows here when it starts.");
          void agents.refetch();
        }}
      />
      {children.length > 0 ? (
        <ChildrenDrawer
          open={sheet === "children"}
          onOpenChange={close}
          childNodes={children}
          now={now}
          onOpen={(child) => { setSheet(null); openChild(child); }}
          onMessageAll={running ? () => { setSteerMode("all"); setSheet("steer"); } : undefined}
        />
      ) : null}
    </div>
  );
}

function failureText(failure: unknown): string {
  console.warn("[web-mobile] agent action failed", failure instanceof Error ? failure.name : typeof failure);
  return failure instanceof WebFeatureUnsupportedError ? "Update Matrix on this computer to do this from the phone." : "Couldn't reach the agent. Try again.";
}

function SteerDrawer({ open, onOpenChange, name, childNodes, initialMode, onSend }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  childNodes: readonly AgentNode[];
  initialMode: SteerMode;
  onSend: (text: string, mode: SteerMode) => Promise<void>;
}) {
  const modes = steerModes(childNodes);
  const [picked, setPicked] = useState<SteerMode | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mode = picked ?? initialMode;
  const chosen = modes.some((option) => option.mode === mode) ? mode : "now";
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSend(text.trim(), chosen);
      setText("");
      setPicked(null);
    } catch (failure: unknown) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer open={open} onOpenChange={(next) => { if (!next) setPicked(null); onOpenChange(next); }}>
      <DrawerContent aria-label={`Steer ${name}`}>
        <DrawerHeader className="text-left">
          <DrawerTitle>{`Steer ${name}`}</DrawerTitle>
          <DrawerDescription>The agent keeps working and reads this at its next step.</DrawerDescription>
        </DrawerHeader>
        <div className="flex flex-col gap-3 px-5 pb-5">
          <div role="radiogroup" aria-label="Who reads it" className="overflow-hidden rounded-[14px] border">
            {modes.map((option) => (
              <button
                key={option.mode}
                type="button"
                role="radio"
                aria-checked={chosen === option.mode}
                onClick={() => setPicked(option.mode)}
                className={`flex w-full flex-col px-3 py-2.5 text-left ${chosen === option.mode ? "bg-secondary" : ""}`}
              >
                <span className="text-sm font-medium">{option.title}</span>
                <span className="text-xs text-muted-foreground">{option.detail}</span>
              </button>
            ))}
          </div>
          <textarea
            aria-label="Message to the agent"
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={chosen === "all" ? 2_000 : 4_000}
            placeholder="Tell the agent…"
            className="min-h-22 rounded-[14px] bg-secondary p-3 text-base"
          />
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button className="min-h-11" disabled={!text.trim() || busy} onClick={() => void send()}>Send</Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

function SpawnDrawer({ open, onOpenChange, onSpawn }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSpawn: (harness: (typeof SPAWN_HARNESSES)[number], task: string) => Promise<void>;
}) {
  const [harness, setHarness] = useState<(typeof SPAWN_HARNESSES)[number]>("claude");
  const [task, setTask] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spawn = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSpawn(harness, task.trim());
      setTask("");
    } catch (failure: unknown) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent aria-label="Spawn a child">
        <DrawerHeader className="text-left">
          <DrawerTitle>Spawn a child</DrawerTitle>
          <DrawerDescription>It reports back here and starts in a new tab in the background.</DrawerDescription>
        </DrawerHeader>
        <div className="flex flex-col gap-3 px-5 pb-5">
          <WebSegmented
            label="Agent"
            options={SPAWN_HARNESSES.map((id) => ({ id, label: id === "opencode" ? "OpenCode" : id[0]!.toUpperCase() + id.slice(1) }))}
            selected={harness}
            onSelect={setHarness}
          />
          <textarea aria-label="Task" value={task} onChange={(event) => setTask(event.target.value)} maxLength={4_000} placeholder="What should it do?" className="min-h-18 rounded-[14px] bg-secondary p-3 text-base" />
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button className="min-h-11" disabled={busy} onClick={() => void spawn()}>Spawn</Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

function ChildrenDrawer({ open, onOpenChange, childNodes, now, onOpen, onMessageAll }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  childNodes: readonly AgentNode[];
  now: number;
  onOpen: (child: AgentNode) => void;
  onMessageAll?: () => void;
}) {
  const view = childrenSheetView(childNodes, now);
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent aria-label={view.title}>
        <DrawerHeader className="text-left">
          <DrawerTitle>{view.title}</DrawerTitle>
          <DrawerDescription>{view.subtitle}</DrawerDescription>
        </DrawerHeader>
        <div className="flex flex-col px-5 pb-5">
          {view.rows.map((row) => {
            const child = childNodes.find((candidate) => candidate.id === row.id)!;
            return (
              <button
                key={row.id}
                type="button"
                disabled={!child.sessionRef}
                aria-label={`${row.title}, ${row.trailing}`}
                onClick={() => onOpen(child)}
                className="flex min-h-11 items-center gap-2 py-1.5 text-left"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{row.title}</span>
                  {row.detail ? <span className="truncate text-xs text-muted-foreground">{row.detail}</span> : null}
                </span>
                <span className={`text-xs ${row.status === "needs_you" ? "text-warning" : "text-muted-foreground"}`}>{row.trailing}</span>
              </button>
            );
          })}
          {onMessageAll ? <Button variant="outline" className="mt-3 min-h-11" onClick={onMessageAll}>Message all</Button> : null}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
