import { Bell, Cloud, GitBranch, Keyboard, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";

import { useWorld } from "../world";

const Item = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
  <span className="flex items-center gap-1.5 [&_svg]:size-3.5">
    {icon}
    {children}
  </span>
);

export const StatusBar = () => {
  const world = useWorld();
  const online = world.computers.filter((computer) => computer.reachability === "online").length;
  const unavailable = world.computers.length - online;
  const working = world.sessions.filter((session) => session.status === "working").length;
  const needYou = world.sessions.filter((session) => session.status === "needs-you").length;
  const branch = world.projects[0]?.branch;

  return (
    <footer className="flex h-status-bar shrink-0 items-center gap-3.5 px-3.5 text-caption text-muted-foreground tabular-nums">
      <Item icon={<Cloud />}>{`${online} online · ${unavailable} unavailable`}</Item>
      {branch ? <Item icon={<GitBranch />}>{branch}</Item> : null}
      <span className="flex-1" />
      <Item icon={<Keyboard />}>Shortcuts</Item>
      <Item icon={<LoaderCircle />}>{`${working} working`}</Item>
      <Item icon={<Bell />}>{`${needYou} need you`}</Item>
    </footer>
  );
};
