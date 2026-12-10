import { ArrowLeft, CheckCheck, LayoutGrid, MessagesSquare, MonitorPlay, Plus, Rabbit, Send } from "lucide-react";
import { hasCommand, useRunCommand } from "@/shell/commands";
import { useLayoutEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { localBridge, THIS_MAC } from "@/features/terminals/local";
import { isBusy } from "@/features/terminals/model";
import { useTerminals } from "@/features/terminals/store";
import { Button, cx, EmptyState, PageTabs, RabbitsIcon, SegmentedControl, Select } from "@matrix-os/studio-ui";
import { cardFor, chipCounts } from "./activity-model";
import { ActivityTab } from "./ActivityTab";
import { BoardTab } from "./BoardTab";
import { useAgentsActivity } from "./data";
import { RunningTab } from "./RunningTab";
import type { GroupBy } from "./running-model";
import { useAgentsView, type AgentsTab } from "./store";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
let mountedPages = 0;

/**
 * Agents (3c.1 `3039:4549`, 85.1 `3315:280850`, section 90): a full page with Back to app, group-by and
 * computer filters, and Running · Board · Rabbits · Activity.
 */
export function AgentsPage() {
  const client = useClient();
  const activity = useAgentsActivity();
  const { tab, groupBy, computer, setTab, setGroupBy, setComputer, openNewAgent, selecting, setSelecting } = useAgentsView();
  const [marking, setMarking] = useState(false);
  const runNamed = useRunCommand();
  const localAgents = useTerminals((state) => Object.values(state.facts).filter((facts) => facts.computer === THIS_MAC && isBusy(facts)).length);
  const ctx = () => shellContext(client);

  // The Agents page owns the whole main card (Figma 3c.1: no sidebar); leaving through the rail restores it.
  useLayoutEffect(() => {
    useWorkspace.setState({ sidebarOpen: false });
    mountedPages += 1;
    return () => {
      mountedPages -= 1;
      // Send to several (3c.6) is a mode of this visit: leaving Agents ends it. Checked after the commit so
      // StrictMode's test remount (and the palette command that opens the page in that mode) keep it.
      queueMicrotask(() => { if (mountedPages === 0) useAgentsView.getState().setSelecting(false); });
    };
  }, []);

  const needs = chipCounts(activity.entries.map((entry) => entry.item)).all;
  const { running: remoteRunning, board, rabbits, computers: reached } = activity.counts;
  // The same computers the sidebar lists: This Mac (desktop app) counts, with its busy agent terminals.
  const thisMac = localBridge() !== null;
  const computers = reached + (thisMac ? 1 : 0);
  const running = remoteRunning === null ? null : remoteRunning + localAgents;
  const subtitle = tab === "board"
    ? board !== null ? `${plural(board, "goal")} across ${plural(computers, "computer")}` : ""
    : running !== null ? `${running} running across ${plural(computers, "computer")}` : "";
  const computerOptions = [{ value: "all", label: "All computers" }, ...activity.reach.map((reach) => ({ value: reach.slot, label: reach.label }))];
  const readable = activity.entries.filter((entry) => cardFor(entry.item, null).tone === "info" && (computer === "all" || entry.slot === computer));

  const markAllRead = async () => {
    setMarking(true);
    const results = await Promise.allSettled(readable.map((entry) =>
      client.computer(entry.slot).agents.inbox.act({ itemId: entry.item.id, action: { type: "dismiss", baseRevision: entry.item.revision } })));
    const failed = results.filter((result) => result.status === "rejected").length;
    if (failed) ctx().notify({ tone: "error", title: `${failed} couldn't be marked read`, body: "Try again in a moment." });
    await activity.reload();
    setMarking(false);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col px-7 pt-6">
      <header className="flex h-7 shrink-0 items-center gap-2.5">
        <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => ctx().setRail("studio")}>Back to app</Button>
        <h1 className="type-title m-0 text-text-primary">Agents</h1>
        <span className="type-body text-text-faint">{subtitle}</span>
        <span className="min-w-0 flex-1" />
        <SegmentedControl<GroupBy> label="Group by" value={groupBy} onChange={setGroupBy} size="md"
          options={[{ value: "status", label: "Status" }, { value: "machine", label: "Machine" }, { value: "project", label: "Project" }]} />
        <Select label="Computers" value={computer} onChange={setComputer} options={computerOptions} />
        <Button variant="primary" icon={Plus} onClick={() => openNewAgent(computer === "all" ? null : computer)}>New agent</Button>
      </header>
      {/* Figma puts the tabs 52px under the title on Running (3c.1), 46px on Board (85.1), 44px on Activity (90.x). */}
      <div className={cx("flex shrink-0 items-end", tab === "running" ? "mt-6" : tab === "board" ? "mt-[18px]" : "mt-4")}>
        <PageTabs<AgentsTab>
          label="Agents"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "running", label: "Running", ...(running !== null ? { count: running } : {}) },
            { value: "board", label: "Board", ...(board !== null ? { count: board } : {}) },
            { value: "rabbits", label: "Rabbits", ...(rabbits !== null ? { count: rabbits } : {}) },
            { value: "activity", label: "Activity", count: needs, attention: true },
          ]}
        />
        <span className="min-w-0 flex-1" />
        {/* One click to the places that have no tab here: the orchestrator lane (94.1), Swarm (5.2), agents' browsers (84.15). */}
        {tab === "board" && hasCommand("orchestration.open") ? <Button size="sm" variant="ghost" icon={MessagesSquare} onClick={() => runNamed("orchestration.open")}>Orchestrator</Button> : null}
        {tab === "running" ? <Button size="sm" variant="ghost" icon={Send} aria-pressed={selecting} onClick={() => setSelecting(!selecting)}>{selecting ? "Done" : "Send to several"}</Button> : null}
        {tab === "running" && hasCommand("browser-use.runs") ? <Button size="sm" variant="ghost" icon={MonitorPlay} onClick={() => runNamed("browser-use.runs")}>Browsers</Button> : null}
        {(tab === "running" || tab === "board") && hasCommand("swarm.open") ? <Button size="sm" variant="ghost" icon={LayoutGrid} onClick={() => runNamed("swarm.open")}>Swarm</Button> : null}
        {tab === "activity" && readable.length ? (
          <Button size="sm" variant="ghost" icon={CheckCheck} disabled={marking} onClick={() => void markAllRead()}>Mark all read</Button>
        ) : null}
      </div>
      {tab === "running" ? <RunningTab activity={activity} groupBy={groupBy} computer={computer} /> : null}
      {tab === "board" ? <BoardTab activity={activity} computer={computer} /> : null}
      {tab === "activity" ? <ActivityTab activity={activity} computer={computer} /> : null}
      {tab === "rabbits" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center pb-16">
          <EmptyState icon={RabbitsIcon} title={rabbits ? `${plural(rabbits, "rabbit")}` : "No rabbits yet"} description="Rabbits work for you around the clock."
            actions={<Button variant="primary" icon={Rabbit} onClick={() => ctx().setRail("rabbits")}>Open Rabbits</Button>} />
        </div>
      ) : null}
    </div>
  );
}
