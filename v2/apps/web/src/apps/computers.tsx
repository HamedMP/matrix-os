import { StatusDot } from "@mos/ui/components/status";
import { Link } from "@tanstack/react-router";
import { MonitorCloud } from "lucide-react";

import { computerIcon, computerMeta, computerStatus, plural } from "../labels";
import { setMode } from "../mode";
import { useWorld } from "../world";

const NoComputers = () => (
  <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
    <MonitorCloud className="size-6 text-muted-foreground" aria-hidden="true" />
    <h2 className="text-heading text-balance">No computers yet</h2>
    <p className="max-w-64 text-muted-foreground">
      Computers you connect to Matrix show up here. Open one to see what is running on it.
    </p>
  </div>
);

export const ComputersApp = () => {
  const world = useWorld();
  if (world.computers.length === 0) return <NoComputers />;
  const online = world.computers.filter((computer) => computer.reachability === "online").length;

  return (
    <div className="flex flex-col gap-1 p-2">
      <p className="px-2.5 pt-1 pb-1.5 text-caption text-muted-foreground tabular-nums">
        {`${plural(world.computers.length, "computer")} · ${online} online`}
      </p>
      {world.computers.map((computer) => (
        <Link
          key={computer.id}
          to="/computers/$computerId"
          params={{ computerId: computer.id }}
          onClick={() => setMode("studio")}
          className="flex h-11 items-center gap-2.5 rounded-md px-2.5 outline-none select-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
        >
          {computerIcon(computer)}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{computer.name}</span>
            <span className="truncate text-caption text-muted-foreground">{computerMeta(computer)}</span>
          </span>
          <StatusDot status={computerStatus(computer)} />
        </Link>
      ))}
    </div>
  );
};
