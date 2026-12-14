import { projectsOn, sessionsOn } from "@mos/client";
import type { Session } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Card, Stat } from "@mos/ui/components/card";
import { PageTabs } from "@mos/ui/components/page-tabs";
import { StatusPill } from "@mos/ui/components/status";
import {
  ArrowRight,
  ArrowUpRight,
  Folder,
  GitBranch,
  MessageSquare,
  Monitor,
  SquareTerminal,
  User,
} from "lucide-react";
import { useParams } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { connectionLabel, plural, sessionIcon, sessionSubtitle, spaceIcon } from "../labels";
import { useWorld } from "../world";

const pages = [
  { value: "overview", label: "Overview" },
  { value: "work", label: "Work" },
  { value: "projects", label: "Projects" },
  { value: "spaces", label: "Spaces" },
  { value: "accounts", label: "AI accounts" },
] as const;

type Page = (typeof pages)[number]["value"];

const CardLink = ({ children }: { children: string }) => (
  <a href="#" className="flex items-center gap-0.5 text-caption text-muted-foreground hover:text-foreground">
    {children}
    <ArrowRight className="size-3" />
  </a>
);

const Item = ({
  icon,
  title,
  subtitle,
  trailing,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  trailing: ReactNode;
}) => (
  <div className="flex min-h-10 items-center gap-2.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
    {icon}
    <div className="flex min-w-0 flex-1 flex-col">
      <span className="truncate">{title}</span>
      <span className="truncate text-caption text-muted-foreground">{subtitle}</span>
    </div>
    {trailing}
  </div>
);

const Open = () => <ArrowUpRight className="size-4 text-faint-foreground" />;

const SessionLine = ({ session, subtitle }: { session: Session; subtitle: string }) => (
  <Item
    icon={sessionIcon(session)}
    title={session.title}
    subtitle={subtitle}
    trailing={
      <span className="flex items-center gap-2.5">
        {session.branch ? (
          <span className="flex h-5 items-center gap-1 rounded-sm border border-border px-1.5 text-caption text-muted-foreground">
            <GitBranch className="size-3.5" />
            {session.branch}
          </span>
        ) : null}
        <StatusPill status={session.status} />
      </span>
    }
  />
);

const EmptyComputer = ({ name }: { name: string }) => (
  <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
    <Monitor className="size-6 text-muted-foreground" />
    <h3 className="text-heading">Nothing running on {name}</h3>
    <p className="max-w-80 text-muted-foreground">
      Start an agent, a chat or a terminal here. It keeps running when you close this window.
    </p>
    <Button className="mt-2">
      <SquareTerminal />
      New terminal
    </Button>
  </div>
);

export const ComputerOverview = () => {
  const { computerId } = useParams({ from: "/computers/$computerId" });
  const world = useWorld();
  const [page, setPage] = useState<Page>("overview");
  const computer = world.computers.find((candidate) => candidate.id === computerId);
  if (!computer) return <EmptyComputer name="this computer" />;

  const sessions = sessionsOn(world, computer.id);
  const projects = projectsOn(world, computer.id);
  const groups = projects
    .map((project) => ({ project, sessions: sessions.filter((session) => session.projectId === project.id) }))
    .filter((group) => group.sessions.length > 0);
  const reachability =
    computer.reachability === "online" ? "Online" : computer.reachability === "retrying" ? "Retrying" : "Offline";

  return (
    <div className="flex flex-col gap-4 px-6 pt-3 pb-8">
      <header className="flex items-center gap-2.5">
        <Monitor className="size-4 text-muted-foreground" />
        <h1 className="text-title">{computer.name}</h1>
        <span className="text-small text-muted-foreground">{`${connectionLabel(computer)} · ${reachability}`}</span>
        <span className="flex-1" />
        <Button>
          <MessageSquare />
          New chat
        </Button>
        <Button variant="primary">
          <SquareTerminal />
          New terminal
        </Button>
      </header>

      <PageTabs tabs={pages} value={page} onValueChange={setPage} />

      <div className="flex items-start gap-5">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="grid grid-cols-4 gap-3">
            <Stat
              label="Agents running"
              value={sessions.filter((s) => s.kind === "agent" && s.status === "working").length}
            />
            <Stat label="Needs attention" value={sessions.filter((s) => s.status === "needs-you").length} />
            <Stat label="Project folders" value={projects.length} />
            <Stat label="Spaces" value={world.spaces.length} />
          </div>
          <Card title="Live now" action={<CardLink>View all</CardLink>}>
            {groups.length === 0 ? (
              <EmptyComputer name={computer.name} />
            ) : (
              groups.map(({ project, sessions: projectSessions }) => (
                <div key={project.id} className="flex flex-col">
                  <span className="pt-1 pb-1 text-small text-muted-foreground">
                    {project.name} <span className="text-faint-foreground">{projectSessions.length}</span>
                  </span>
                  {projectSessions.map((session) => (
                    <SessionLine
                      key={session.id}
                      session={session}
                      subtitle={sessionSubtitle(session, world.accounts, project.name)}
                    />
                  ))}
                </div>
              ))
            )}
          </Card>
        </div>

        <div className="flex w-side-column shrink-0 flex-col gap-4">
          <Card title="Spaces" action={<CardLink>Spaces</CardLink>}>
            {world.spaces.map((space) => (
              <Item
                key={space.id}
                icon={spaceIcon(space)}
                title={space.name}
                subtitle={`${plural(space.tabCount, "tab")} across ${plural(space.computerCount, "computer")}`}
                trailing={<Open />}
              />
            ))}
          </Card>
          <Card title="Projects" action={<CardLink>Projects</CardLink>}>
            {projects.map((project) => (
              <Item
                key={project.id}
                icon={<Folder />}
                title={project.name}
                subtitle={[project.path, project.branch].filter(Boolean).join(" · ")}
                trailing={<Open />}
              />
            ))}
          </Card>
          <Card title="AI accounts" action={<CardLink>AI accounts</CardLink>}>
            {world.accounts.map((account) => (
              <Item
                key={account.id}
                icon={<User />}
                title={account.label}
                subtitle={account.harness}
                trailing={<Open />}
              />
            ))}
          </Card>
        </div>
      </div>
    </div>
  );
};
