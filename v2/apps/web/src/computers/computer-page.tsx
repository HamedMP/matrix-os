import type { Computer } from "@mos/contracts";
import { AlertDialog } from "@mos/ui/components/alert-dialog";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { Layers, MessageSquare, RotateCw, SquareTerminal, Trash2 } from "lucide-react";
import { useState } from "react";

import { openNewChat } from "../chat/open";
import { computerIcon, computerMeta } from "../labels";
import { PlaceName } from "../library/place-rename";
import { PlaceOverview } from "../library/place-overview";
import { runNewTerminal } from "../terminal/keys";
import { useWorld } from "../world";
import { computersPort, useComputers } from "./use-computers";

const online = (computer: Computer) => computer.isThisComputer || computer.reachability === "online";

const StartButtons = ({ chat }: { readonly chat: boolean }) => {
  const router = useRouter();
  const world = useWorld();
  return (
    <>
      {chat ? (
        <Button title="New chat · ⌘N" onClick={() => openNewChat(router, world)}>
          <MessageSquare />
          New chat
        </Button>
      ) : null}
      <Button variant="primary" title="New terminal · ⌘T" onClick={() => runNewTerminal(router, world)}>
        <SquareTerminal />
        New terminal
      </Button>
    </>
  );
};

const Title = ({ children }: { readonly children: string }) => <h1 className="truncate text-title">{children}</h1>;

/** Every computer at once: what runs where, and the projects and Spaces across them. */
export const AllComputersPlace = () => {
  const world = useWorld();
  const { view } = useSearch({ from: "/computers" });
  const navigate = useNavigate({ from: "/computers" });
  const up = world.computers.filter(online).length;
  const down = world.computers.length - up;
  return (
    <PlaceOverview
      scope={{ kind: "all" }}
      view={view}
      onView={(next) => void navigate({ search: { view: next } })}
      header={{
        icon: <Layers aria-hidden="true" />,
        title: <Title>All computers</Title>,
        caption: down > 0 ? `${up} online · ${down} unavailable` : `${up} online`,
        actions: <StartButtons chat />,
      }}
    />
  );
};

const stateCaption = (computer: Computer) => {
  const route = computerMeta(computer);
  return online(computer) ? `${route} · Online` : route;
};

/** One computer's page: what runs on it, its project folders, Spaces and AI accounts. */
export const ComputerPage = ({ computer }: { readonly computer: Computer }) => {
  const router = useRouter();
  const { view } = useSearch({ from: "/computers/$computerId" });
  const navigate = useNavigate({ from: "/computers/$computerId" });
  const remote = useComputers();
  const record = remote.computers.find((entry) => entry.id === computer.id);
  const problem = remote.tunnels[computer.id]?.problem;
  const [removing, setRemoving] = useState(false);

  const remove = async () => {
    await computersPort().remove(computer.id);
    void router.navigate({ to: "/computers" });
  };

  return (
    <>
      <PlaceOverview
        scope={{ kind: "computer", computerId: computer.id }}
        view={view ?? "overview"}
        onView={(next) => void navigate({ search: { view: next } })}
        header={{
          icon: computerIcon(computer),
          title: <PlaceName key={computer.id} target={{ kind: "computer", item: computer }} />,
          caption: [stateCaption(computer), record?.host].filter(Boolean).join(" · "),
          actions: (
            <>
              {record ? (
                <IconButton label="Remove computer…" icon={<Trash2 />} onClick={() => setRemoving(true)} />
              ) : null}
              {online(computer) ? (
                <StartButtons chat={computer.isThisComputer} />
              ) : (
                <Button onClick={() => computersPort().retry(computer.id)}>
                  <RotateCw />
                  Retry now
                </Button>
              )}
            </>
          ),
        }}
        lead={problem ? <p className="text-small text-status-failed-text">{problem}</p> : undefined}
      />
      <AlertDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${computer.name}?`}
        description="Matrix stops connecting to it. Everything running there keeps running, and matrix-core stays installed. You can add it again later."
        confirmLabel="Remove computer"
        onConfirm={() => void remove()}
      />
    </>
  );
};
