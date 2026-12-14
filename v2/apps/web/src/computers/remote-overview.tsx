import { liveSpaces, spaceName } from "@mos/client";
import type { Computer } from "@mos/contracts";
import { AlertDialog } from "@mos/ui/components/alert-dialog";
import { Button } from "@mos/ui/components/button";
import { Card } from "@mos/ui/components/card";
import { ListRow } from "@mos/ui/components/list-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link, useRouter } from "@tanstack/react-router";
import { Layers, RotateCw, Server, SquareTerminal, Trash2 } from "lucide-react";
import { useState } from "react";

import { computerMeta, computerStatus, plural } from "../labels";
import { openTab } from "../terminal/store";
import { workspaceKeyOf } from "../terminal/actions";
import { computersPort, useComputers } from "./use-computers";

const liveNote = {
  starting: "Looking for running Spaces…",
  missing: "No Spaces are running on this computer yet.",
  unavailable: "Matrix could not read the Spaces running on this computer.",
} as const;

export const RemoteOverview = ({ computer }: { readonly computer: Computer }) => {
  const router = useRouter();
  const state = useComputers();
  const [removing, setRemoving] = useState(false);
  const record = state.computers.find((entry) => entry.id === computer.id);
  const tunnel = state.tunnels[computer.id];
  const world = state.live[computer.id]?.world;
  const spaces = liveSpaces(state).filter((ref) => ref.computer.id === computer.id);
  const online = computer.reachability === "online";

  const remove = async () => {
    await computersPort().remove(computer.id);
    void router.navigate({ to: "/" });
  };

  return (
    <div className="flex flex-col gap-4 px-6 pt-3 pb-8">
      <header className="flex items-center gap-2.5">
        <Server className="size-4 text-muted-foreground" aria-hidden="true" />
        <h1 className="text-title text-balance">{computer.name}</h1>
        <span className="flex items-center gap-1.5 text-small text-muted-foreground">
          <StatusDot status={computerStatus(computer)} />
          {[computerMeta(computer), record?.host, record ? `${record.os} · ${record.arch}` : null]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span className="flex-1" />
        {online ? null : (
          <Button onClick={() => computersPort().retry(computer.id)}>
            <RotateCw />
            Retry now
          </Button>
        )}
        <Button variant="primary" disabled={!online} onClick={() => openTab(workspaceKeyOf(computer.id))}>
          <SquareTerminal />
          New terminal
        </Button>
      </header>
      {tunnel?.problem ? <p className="text-small text-status-failed-text">{tunnel.problem}</p> : null}
      <Card title={spaces.length > 0 ? `Live Spaces · ${spaces.length}` : "Live Spaces"}>
        {spaces.length === 0 ? (
          <p className="py-2 text-small text-muted-foreground">
            {online
              ? world && world.state !== "ready"
                ? liveNote[world.state]
                : liveNote.starting
              : "Spaces show up here once the computer is online."}
          </p>
        ) : (
          spaces.map((ref) => (
            <ListRow
              key={ref.id}
              icon={<Layers />}
              label={spaceName(ref.space)}
              description={[plural(ref.space.tabs.length, "tab"), ref.space.folder].filter(Boolean).join(" · ")}
              render={<Link to="/spaces/$spaceId" params={{ spaceId: ref.id }} />}
            />
          ))
        )}
      </Card>
      <div>
        <Button variant="ghost" onClick={() => setRemoving(true)}>
          <Trash2 />
          Remove computer…
        </Button>
      </div>
      <AlertDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${computer.name}?`}
        description="Matrix stops connecting to it. Everything running there keeps running, and matrix-core stays installed. You can add it again later."
        confirmLabel="Remove computer"
        onConfirm={() => void remove()}
      />
    </div>
  );
};
