import { ArrowLeft, Bot, LayoutGrid, Play, Plus, Rabbit } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { registry } from "@/platform/registry";
import { runCommand } from "@/shell/commands";
import { Button, EmptyState, PageTabs, SegmentedControl, Select, SwarmIcon } from "@matrix-os/studio-ui";
import { chipCounts } from "./activity-model";
import { ActivityTab } from "./ActivityTab";
import { useAgentsActivity } from "./data";

type AgentsTab = "running" | "board" | "rabbits" | "activity";
type GroupBy = "status" | "machine" | "project";

/**
 * Agents (section 90 3442:238131, 3c.3/3c.4): a full page with Back to app, group-by and computer
 * filters, and Running / Board / Rabbits / Activity. Activity is built here; the other tabs hand off
 * to their own journeys until those land.
 */
export function AgentsPage() {
  const client = useClient();
  const activity = useAgentsActivity();
  const [tab, setTab] = useState<AgentsTab>("activity");
  const [groupBy, setGroupBy] = useState<GroupBy>("status");
  const [computer, setComputer] = useState("all");
  const ctx = () => shellContext(client);

  // The Agents page owns the whole main card (Figma 90.x: no sidebar); leaving through the rail restores it.
  useLayoutEffect(() => {
    useWorkspace.setState({ sidebarOpen: false });
  }, []);

  const needs = chipCounts(activity.entries.map((entry) => entry.item)).all;
  const subtitle = activity.counts.running !== null
    ? `${activity.counts.running} across ${activity.counts.computers} ${activity.counts.computers === 1 ? "computer" : "computers"}`
    : "";
  const run = (id: string, fallback: string) => {
    const command = registry.commands.find((candidate) => candidate.id === id);
    if (command) runCommand(command, ctx());
    else ctx().notify({ tone: "info", title: fallback });
  };
  const computerOptions = [{ value: "all", label: "All computers" }, ...activity.reach.map((reach) => ({ value: reach.slot, label: reach.label }))];

  return (
    <div className="flex min-h-0 flex-1 flex-col px-7 pt-6">
      <header className="flex h-7 shrink-0 items-center gap-2.5">
        <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => ctx().setRail("studio")}>Back to app</Button>
        <h1 className="type-title m-0 text-text-primary">Agents</h1>
        <span className="type-body text-text-faint">{subtitle}</span>
        <span className="min-w-0 flex-1" />
        <SegmentedControl<GroupBy> label="Group by" value={groupBy} onChange={setGroupBy} size="md"
          options={[{ value: "status", label: "Status" }, { value: "machine", label: "Machine" }, { value: "project", label: "Project" }]} />
        <Select label="Computers" value={computer} onChange={setComputer} options={computerOptions} />
        <Button variant="primary" icon={Plus} onClick={() => run("agents.new", "Starting agents from here isn't built yet")}>New agent</Button>
      </header>
      <PageTabs<AgentsTab>
        label="Agents"
        className="mt-4 shrink-0"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "running", label: "Running", ...(activity.counts.running !== null ? { count: activity.counts.running } : {}) },
          { value: "board", label: "Board", ...(activity.counts.board !== null ? { count: activity.counts.board } : {}) },
          { value: "rabbits", label: "Rabbits", ...(activity.counts.rabbits !== null ? { count: activity.counts.rabbits } : {}) },
          { value: "activity", label: "Activity", count: needs },
        ]}
      />
      {tab === "activity" ? <ActivityTab activity={activity} computer={computer} /> : null}
      {tab === "running" ? (
        <Handoff icon={SwarmIcon} title={activity.counts.running ? `${activity.counts.running} agents running` : "No agents running"} description="Start a session or hatch a rabbit."
          actions={<>
            <Button variant="primary" icon={Play} onClick={() => run("terminal.new", "Terminals aren't ready yet")}>Start a task</Button>
            <Button variant="outline" icon={Rabbit} onClick={() => ctx().setRail("rabbits")}>Hatch a rabbit</Button>
          </>} />
      ) : null}
      {tab === "board" ? <Handoff icon={LayoutGrid} title="The board lives in Team" description="Tickets, owners and handoffs in one place." actions={<Button variant="primary" onClick={() => run("team.board", "The Team board isn't ready yet")}>Open Team board</Button>} /> : null}
      {tab === "rabbits" ? <Handoff icon={Bot} title="Your rabbits" description="Rabbits have their own home on the rail." actions={<Button variant="primary" onClick={() => ctx().setRail("rabbits")}>Open Rabbits</Button>} /> : null}
    </div>
  );
}

function Handoff(props: Parameters<typeof EmptyState>[0]) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center pb-16">
      <EmptyState {...props} />
    </div>
  );
}
