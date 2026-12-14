import type { Computer } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { Layers, MessageSquare, RotateCw, SquareTerminal, Trash2 } from "lucide-react";
import { useRef, useState } from "react";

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
  const [removal, setRemoval] = useState<"closed" | "confirm" | "pending" | "failed">("closed");
  const trigger = useRef<HTMLSpanElement>(null);

  const remove = async () => {
    if (removal !== "confirm" && removal !== "failed") return;
    setRemoval("pending");
    try {
      await computersPort().remove(computer.id);
      await router.navigate({ to: "/computers" });
    } catch (error) {
      console.warn("computers: could not remove computer", error);
      setRemoval("failed");
    }
  };
  const cancel = () => {
    if (removal === "pending") return;
    setRemoval("closed");
    trigger.current?.querySelector("button")?.focus();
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
                <span ref={trigger}>
                  <IconButton
                    label="Remove computer…"
                    icon={<Trash2 />}
                    onClick={() => {
                      if (removal === "closed") setRemoval("confirm");
                    }}
                  />
                </span>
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
        notice={
          removal !== "closed" ? (
            <section
              aria-label={`Remove ${computer.name}`}
              className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  cancel();
                } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void remove();
                }
              }}
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">Remove {computer.name}?</p>
                <p className="text-small text-muted-foreground">
                  Matrix stops connecting to this computer. Its agents and terminals keep running.
                </p>
                {removal === "failed" ? (
                  <p role="alert" className="text-small text-destructive">
                    Could not remove the computer.
                  </p>
                ) : null}
              </div>
              <Button autoFocus disabled={removal === "pending"} onClick={cancel}>
                Cancel <Kbd>Esc</Kbd>
              </Button>
              <Button disabled={removal === "pending"} onClick={() => void remove()}>
                <span className="text-destructive">
                  {removal === "pending" ? "Removing…" : removal === "failed" ? "Retry removal" : "Remove computer"}
                </span>
                <Kbd>⌘↵</Kbd>
              </Button>
            </section>
          ) : problem ? (
            <p role="status" className="text-small text-status-failed-text">
              Matrix could not connect to this computer.
            </p>
          ) : undefined
        }
      />
    </>
  );
};
