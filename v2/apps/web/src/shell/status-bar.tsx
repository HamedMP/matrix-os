import { Bell, Cloud, LoaderCircle } from "lucide-react";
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

  return (
    <footer className="flex h-status-bar items-center gap-3.5 px-3.5 text-caption text-muted-foreground tabular-nums select-none">
      <Item icon={<Cloud />}>
        {unavailable > 0 ? `${online} online · ${unavailable} unavailable` : `${online} online`}
      </Item>
      <span className="flex-1" />
      {working > 0 ? <Item icon={<LoaderCircle />}>{`${working} working`}</Item> : null}
      {needYou > 0 ? <Item icon={<Bell />}>{`${needYou} need you`}</Item> : null}
    </footer>
  );
};
