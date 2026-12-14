import { sessionsOn } from "@mos/client";
import type { Session } from "@mos/contracts";
import { Card } from "@mos/ui/components/card";
import { StatusPill } from "@mos/ui/components/status";
import { useParams } from "@tanstack/react-router";
import { Monitor } from "lucide-react";

import { connectionLabel, sessionIcon, sessionSubtitle } from "../labels";
import { useWorld } from "../world";

const reachabilityLabel = {
  online: "Online",
  connecting: "Connecting",
  retrying: "Retrying",
  offline: "Offline",
} as const;

const SessionLine = ({ session, subtitle }: { session: Session; subtitle: string }) => (
  <div className="flex min-h-10 items-center gap-2.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
    {sessionIcon(session)}
    <div className="flex min-w-0 flex-1 flex-col">
      <span className="truncate">{session.title}</span>
      <span className="truncate text-caption text-muted-foreground">{subtitle}</span>
    </div>
    <StatusPill status={session.status} />
  </div>
);

const NothingRunning = ({ name }: { name: string }) => (
  <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
    <Monitor className="size-6 text-muted-foreground" aria-hidden="true" />
    <h2 className="text-heading text-balance">Nothing running on {name} yet</h2>
    <p className="max-w-80 text-muted-foreground">
      Terminals, chats and agents you start on this computer show up here and keep running when you close the window.
    </p>
  </div>
);

export const ComputerOverview = () => {
  const { computerId } = useParams({ from: "/computers/$computerId" });
  const world = useWorld();
  const computer = world.computers.find((candidate) => candidate.id === computerId);
  if (!computer) return <NothingRunning name="this computer" />;

  const sessions = sessionsOn(world, computer.id);
  const projectName = (session: Session) => world.projects.find((project) => project.id === session.projectId)?.name;

  return (
    <div className="flex flex-col gap-4 px-6 pt-3 pb-8">
      <header className="flex items-center gap-2.5">
        <Monitor className="size-4 text-muted-foreground" aria-hidden="true" />
        <h1 className="text-title text-balance">{computer.name}</h1>
        <span className="text-small text-muted-foreground">
          {`${connectionLabel(computer)} · ${reachabilityLabel[computer.reachability]}`}
        </span>
      </header>
      <Card title="Live now">
        {sessions.length === 0 ? (
          <NothingRunning name={computer.name} />
        ) : (
          sessions.map((session) => (
            <SessionLine
              key={session.id}
              session={session}
              subtitle={sessionSubtitle(session, world.accounts, projectName(session))}
            />
          ))
        )}
      </Card>
    </div>
  );
};
