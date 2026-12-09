import { ExternalLink, MessageSquare, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import type { RabbitRun } from "@matrix-os/contracts/rabbits";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { shellContext } from "@/platform/shell-context";
import { BrandLogo, Button, EmptyState, MachineChip, MemberTile, PageTabs, Pill, StatusGlyph, type AgentStatus } from "@matrix-os/studio-ui";
import { Bot } from "lucide-react";
import { messageMember, openBoard, runIfPresent, teleport } from "./actions";
import { FIGMA_NOVA } from "./fixtures";
import { runLine, type TeamEmployee } from "./model";
import { Card, CardTitle } from "./parts";
import { useTeam } from "./store";

type ProfileTab = "overview" | "computer" | "inbox" | "integrations" | "tasks" | "activity";

/** 15.2 AI employee profile (3081:30765): header, page tabs, Computer / Inbox / Integrations / Tasks / Activity cards. */
export function EmployeeProfile({ tab }: SurfaceProps) {
  const { view, status } = useTeam();
  const rabbitId = typeof tab.params.rabbitId === "string" ? tab.params.rabbitId : "";
  const employee = view.employees.find((candidate) => candidate.id === rabbitId);
  if (!employee) {
    return (
      <div className="flex flex-1 items-center justify-center">
        {status === "loading" ? null : <EmptyState icon={Bot} title="This AI employee is gone" description="They may have been retired or moved to another team." />}
      </div>
    );
  }
  return <Profile employee={employee} />;
}

function Profile({ employee }: { employee: TeamEmployee }) {
  const client = useClient();
  const ctx = () => shellContext(client);
  const [page, setPage] = useState<ProfileTab>("overview");
  const figma = fixtureActive("figma") && employee.id === "bot_nova";
  const runs = useRuns(employee.id, !fixtureActive("figma"));
  const show = (part: ProfileTab) => page === "overview" || page === part;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-3 border-b border-border-default px-7 pt-5">
        <div className="flex items-center gap-2.5">
          <MemberTile name={employee.name} kind="ai" size={32} />
          <h1 className="type-title m-0 text-text-primary">{employee.name}</h1>
          <Pill tone="brand">AI employee</Pill>
          <span className="type-body min-w-0 truncate text-text-faint">{[employee.title, figma ? FIGMA_NOVA.since : null].filter(Boolean).join(" · ")}</span>
          <span className="min-w-0 flex-1" />
          <Button variant="outline" icon={MessageSquare} onClick={() => messageMember(ctx(), employee.name)}>Message</Button>
          <Button variant="outline" icon={Plus} onClick={() => openBoard(ctx())}>Assign task</Button>
          <Button variant="primary" icon={ExternalLink} onClick={() => teleport(ctx(), employee.name)}>Teleport</Button>
        </div>
        <PageTabs<ProfileTab>
          label={`${employee.name} profile`}
          value={page}
          onChange={setPage}
          tabs={[
            { value: "overview", label: "Overview" }, { value: "computer", label: "Computer" }, { value: "inbox", label: "Inbox" },
            { value: "integrations", label: "Integrations" }, { value: "tasks", label: "Tasks" }, { value: "activity", label: "Activity" },
          ]}
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`grid items-start gap-5 p-6 ${page === "overview" ? "grid-cols-2" : "grid-cols-1"}`}>
          {(show("computer") || show("inbox")) ? (
            <div className="flex min-w-0 flex-col gap-4">
              {show("computer") ? <ComputerCard employee={employee} figma={figma} onTeleport={() => teleport(ctx(), employee.name)} /> : null}
              {show("inbox") ? <InboxCard employee={employee} figma={figma} /> : null}
            </div>
          ) : null}
          {(show("integrations") || show("tasks") || show("activity")) ? (
            <div className="flex min-w-0 flex-col gap-4">
              {show("integrations") ? <IntegrationsCard employee={employee} figma={figma} onConnect={() => runIfPresent(ctx(), "integrations.open", { title: "Connecting apps isn't here yet", body: "Connect GitHub from Settings › Integrations." })} /> : null}
              {show("tasks") ? <TasksCard figma={figma} /> : null}
              {show("activity") ? <ActivityCard figma={figma} runs={runs} /> : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function useRuns(rabbitId: string, live: boolean): RabbitRun[] | null {
  const client = useClient();
  const [runs, setRuns] = useState<RabbitRun[] | null>(null);
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    client.rabbits.activity.list({ rabbitId })
      .then((result) => { if (!cancelled) setRuns(result.runs.slice(0, 5)); })
      .catch((error: unknown) => {
        console.warn("[team] rabbit activity unavailable", error instanceof Error ? error.name : "UnknownError");
        if (!cancelled) setRuns([]);
      });
    return () => { cancelled = true; };
  }, [client, rabbitId, live]);
  return runs;
}

function ComputerCard({ employee, figma, onTeleport }: { employee: TeamEmployee; figma: boolean; onTeleport(): void }) {
  return (
    <Card as="section" label="Computer" className="flex flex-col gap-2.5 p-4">
      <CardTitle>Computer</CardTitle>
      {/* A quiet preview of the employee's desktop; the live view opens with Teleport. */}
      <div aria-hidden className="flex h-[150px] flex-col gap-1.5 rounded-md border border-border-default bg-surface-sunken p-2.5">
        <div className="h-3 w-[200px] rounded-[3px] bg-border-default" />
        <div className="flex gap-1.5">
          <div className="h-[90px] w-[140px] rounded-[4px] border border-border-default bg-surface-base" />
          <div className="h-[90px] w-[180px] rounded-[4px] border border-border-default bg-surface-base" />
        </div>
      </div>
      <div className="flex items-center gap-2">
        {employee.computer ? <MachineChip name={employee.computer.name} state={employee.computer.state} /> : null}
        <span className="type-small min-w-0 flex-1 truncate text-text-muted">{figma ? FIGMA_NOVA.computerMeta : employee.computer?.state === "offline" ? "Offline" : "Runs 24/7"}</span>
        <Button size="sm" variant="outline" onClick={onTeleport}>Teleport</Button>
      </div>
    </Card>
  );
}

function InboxCard({ employee, figma }: { employee: TeamEmployee; figma: boolean }) {
  return (
    <Card as="section" label="Inbox" className="flex flex-col gap-2.5 p-4">
      <CardTitle>Inbox</CardTitle>
      {employee.identity ? <span className="type-small text-text-muted">{employee.identity}</span> : null}
      {figma ? (
        FIGMA_NOVA.inbox.map((mail) => (
          <div key={mail.from} className="flex items-center gap-2">
            <BrandLogo brand="gmail" />
            <span className="type-small-medium shrink-0 text-text-primary">{mail.from}</span>
            <span className="type-small min-w-0 truncate text-text-muted">{mail.text}</span>
          </div>
        ))
      ) : (
        <span className="type-small text-text-faint">No mailbox connected yet.</span>
      )}
    </Card>
  );
}

function IntegrationsCard({ employee, figma, onConnect }: { employee: TeamEmployee; figma: boolean; onConnect(): void }) {
  const rows = figma
    ? FIGMA_NOVA.integrations
    : employee.integrations.map((brand) => ({ brand, label: brand === "slack" ? `Slack (${employee.identity.match(/@\S+/)?.[0] ?? "connected"})` : brand, connected: true }));
  return (
    <Card as="section" label="Integrations" className="flex flex-col gap-2.5 p-4">
      <CardTitle>Integrations</CardTitle>
      {rows.length ? rows.map((row) => (
        <div key={row.brand} className="flex min-h-[18px] items-center gap-2">
          <BrandLogo brand={row.brand} size={16} />
          <span className="type-small min-w-0 flex-1 truncate text-text-primary">{row.label}</span>
          {row.connected ? <Pill tone="done">Connected</Pill> : <Button size="sm" variant="outline" onClick={onConnect}>Connect</Button>}
        </div>
      )) : <span className="type-small text-text-faint">No apps connected yet.</span>}
    </Card>
  );
}

function TasksCard({ figma }: { figma: boolean }) {
  return (
    <Card as="section" label="Current tasks" className="flex flex-col gap-2.5 p-4">
      <CardTitle>Current tasks</CardTitle>
      {figma ? FIGMA_NOVA.tasks.map((task) => (
        <div key={task.id} className="flex items-center gap-2">
          <StatusGlyph status={task.status as AgentStatus} />
          <span className="type-mono shrink-0 text-text-faint">{task.id}</span>
          <span className="type-small min-w-0 truncate text-text-primary">{task.title}</span>
        </div>
      )) : <span className="type-small text-text-faint">Nothing assigned.</span>}
    </Card>
  );
}

function ActivityCard({ figma, runs }: { figma: boolean; runs: RabbitRun[] | null }) {
  const lines = figma ? FIGMA_NOVA.activity : (runs ?? []).map((run) => runLine(run));
  return (
    <Card as="section" label="Activity" className="flex flex-col gap-2.5 p-4">
      <CardTitle>Activity</CardTitle>
      {lines.length ? lines.map((line, index) => (
        <p key={`${line.when}-${index}`} className="type-small m-0 flex gap-1.5">
          <span className="text-text-muted">{line.when}</span>
          <span className="text-text-primary">{line.text}</span>
        </p>
      )) : <span className="type-small text-text-faint">{runs === null && !figma ? "Loading…" : "No runs yet."}</span>}
    </Card>
  );
}
