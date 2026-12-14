import { hostComputers, findLiveSpace, type WorldSnapshot } from "@mos/client";
import { ComputerId, ProjectId, SpaceId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { HarnessIcon, harnessNames } from "./driver";
import { ChipSelect, ContextChip } from "@mos/ui/components/chip-select";
import { useRouter } from "@tanstack/react-router";
import { Folder, FolderX, Layers } from "lucide-react";
import { useState, useLayoutEffect, type ReactNode } from "react";

import { computerIcon } from "../labels";
import { libraryIcon } from "../library/icons";
import { useScope } from "../library/scope";
import { openTab } from "../terminal/store";
import { workspaceKeyOf } from "../terminal/actions";
import { focusChat } from "./live";
import { loadHarnesses, useHarnesses } from "./selection";
import { useWorld } from "../world";
import { setDraftPlace, type ChatTab } from "./tabs";

const none = "none";

const DraftContext = ({ tab, world }: { tab: ChatTab; world: WorldSnapshot }) => {
  const project = world.projects.find((p) => p.id === tab.projectId);
  const projects = [
    { value: none, label: "No project", icon: <FolderX /> },
    ...world.projects.map((candidate) => {
      const linked = world.computers.filter(
        (c) => candidate.locations.some((l) => l.computerId === c.id) && c.reachability === "online",
      );
      const best = linked.find((c) => c.id === tab.computerId) ?? linked[0];
      return {
        value: candidate.id,
        label: candidate.name,
        icon: libraryIcon(candidate),
        disabled: !best,
        hint: best?.id === tab.computerId ? "" : (best?.name ?? "Unavailable"),
        computerId: best?.id,
      };
    }),
  ];
  const computers = world.computers.map((computer) => {
    const hint =
      computer.reachability !== "online"
        ? "Offline"
        : project && !project.locations.some((l) => l.computerId === computer.id)
          ? "No linked folder"
          : "";
    return { value: computer.id, label: computer.name, icon: computerIcon(computer), disabled: !!hint, hint };
  });
  if (!computers.some((c) => c.value === tab.computerId))
    computers.push({
      value: tab.computerId,
      label: "Unavailable computer",
      icon: <FolderX />,
      disabled: true,
      hint: "Offline",
    });
  const spaces = [
    { value: none, label: "No Space", icon: <Layers /> },
    ...world.spaces.map((space) => ({ value: space.id, label: space.name, icon: libraryIcon(space) })),
  ];
  return (
    <div role="group" aria-label="Chat setup" className="flex min-w-0 items-center gap-1">
      <ChipSelect
        label="Project"
        options={projects}
        value={tab.projectId ?? none}
        onValueChange={(value) => {
          const selected = projects.find((p) => p.value === value);
          setDraftPlace(tab.id, {
            projectId: value === none ? null : ProjectId.parse(value),
            computerId:
              selected && "computerId" in selected && selected.computerId ? selected.computerId : tab.computerId,
          });
        }}
      />
      <ChipSelect
        label="Computer"
        options={computers}
        value={tab.computerId}
        onValueChange={(value) => setDraftPlace(tab.id, { computerId: ComputerId.parse(value) })}
      />
      <ChipSelect
        label="Space"
        options={spaces}
        value={tab.spaceId ?? none}
        onValueChange={(value) => {
          const spaceId = value === none ? null : SpaceId.parse(value);
          const start = world.spaces.find((s) => s.id === spaceId)?.startIn;
          const computerId =
            start?.computerId ??
            (spaceId ? findLiveSpace(hostComputers().snapshot(), spaceId)?.computer.id : undefined);
          setDraftPlace(tab.id, { spaceId, ...(computerId ? { computerId, projectId: null } : {}) });
        }}
      />
    </div>
  );
};

const ChatLinks = ({ tab, world }: { tab: ChatTab; world: WorldSnapshot }) => {
  const router = useRouter();
  const scope = useScope();
  const project = world.projects.find((candidate) => candidate.id === tab.projectId);
  const computer = world.computers.find((candidate) => candidate.id === tab.computerId);
  const space = world.spaces.find((candidate) => candidate.id === tab.spaceId);
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      {project ? (
        <ContextChip
          icon={<Folder />}
          label={project.name}
          title={`Open project · ${project.name}`}
          onClick={() => void router.navigate({ to: "/projects/$projectId", params: { projectId: project.id } })}
        />
      ) : null}
      {computer && (scope.kind !== "computer" || scope.computerId !== computer.id) ? (
        <ContextChip
          icon={computerIcon(computer)}
          label={computer.name}
          title={`Open computer · ${computer.name}`}
          onClick={() => void router.navigate({ to: "/computers/$computerId", params: { computerId: computer.id } })}
        />
      ) : null}
      {space ? (
        <ContextChip
          icon={libraryIcon(space)}
          label={space.name}
          title={`Open Space · ${space.name}`}
          onClick={() => void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: space.id } })}
        />
      ) : null}
    </div>
  );
};

export const ChatSetup = ({ tab, world }: { tab: ChatTab; world: WorldSnapshot }) => {
  const computer = world.computers.find((c) => c.id === tab.computerId);
  const list = useHarnesses();
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const online = computer?.reachability === "online";
  if (!computer) return <span role="alert">This computer is unavailable.</span>;
  const name = computer.name;
  if (!online)
    return (
      <div role="status" className="flex items-center gap-2 text-small text-muted-foreground">
        {name} is {computer.reachability}.
        {window.matrixDesktop ? (
          <Button size="sm" title="Reconnect · ↵" onClick={() => hostComputers().retry(computer.id)}>
            Reconnect
          </Button>
        ) : null}
      </div>
    );
  if (list.kind === "loading") return null;
  const issues =
    list.kind === "failed"
      ? []
      : list.harnesses.filter(
          (h) =>
            h.computerId === computer.id &&
            h.harness !== "hermes" &&
            h.state !== "ready" &&
            (!tab.sessionId || tab.driver === h.harness || tab.harness === h.harness),
        );
  if (!issues.length && list.kind !== "failed") return null;
  const terminal = () => {
    openTab(workspaceKeyOf(computer.id));
    void router.navigate({ to: "/computers/$computerId", params: { computerId: computer.id } });
  };
  return (
    <div role="status" className="flex flex-wrap items-center justify-center gap-2 text-small text-muted-foreground">
      {list.kind === "failed" ? (
        <span>
          {name} · {list.message}
        </span>
      ) : null}
      {issues.length > 2 ? (
        <Button size="sm" variant="ghost" title="Agent setup · ↵" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Hide setup" : `Set up agents (${issues.length})`} ↵
        </Button>
      ) : null}
      {(expanded || issues.length <= 2
        ? issues
        : issues.filter((h) => h.harness === "codex" || h.harness === "claude-code")
      ).map(({ harness, state, remedy }) => {
        const label = harnessNames[harness];
        const message =
          state === "signed-out"
            ? `Sign in to ${label} on ${name}`
            : state === "missing"
              ? `${label} isn’t installed on ${name}`
              : `Check ${label} on ${name}`;
        return (
          <span key={harness} className="inline-flex items-center gap-1">
            <HarnessIcon harness={harness} />
            {message}
            {remedy ? " · " + remedy : ""}
          </span>
        );
      })}
      <Button size="sm" title={`Open a terminal on ${name} · ↵`} onClick={terminal}>
        Open terminal
      </Button>
      <Button size="sm" variant="ghost" title="Check again · ↵" onClick={() => void loadHarnesses(true)}>
        Check again
      </Button>
    </div>
  );
};

export const ChatHeader = ({ tab, trailing, starting }: { tab: ChatTab; trailing?: ReactNode; starting?: boolean }) => {
  const world = useWorld();
  const online = world.computers.some((c) => c.id === tab.computerId && c.reachability === "online");
  useLayoutEffect(() => {
    const clear = focusChat(tab.computerId);
    if (online) void loadHarnesses(true);
    return clear;
  }, [tab.computerId, online]);

  return (
    <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 py-1.5">
      {tab.driver || tab.harness ? <HarnessIcon harness={tab.driver ?? tab.harness} /> : null}
      <h1 className="max-w-80 truncate text-body font-semibold">{tab.title}</h1>
      {!window.matrixDesktop ? <span className="text-caption text-muted-foreground">Simulation</span> : null}
      {tab.sessionId || starting ? <ChatLinks tab={tab} world={world} /> : <DraftContext tab={tab} world={world} />}
      {trailing ? <div className="ml-auto flex shrink-0 items-center gap-1">{trailing}</div> : null}
      {tab.sessionId ? <ChatSetup tab={tab} world={world} /> : null}
    </header>
  );
};
