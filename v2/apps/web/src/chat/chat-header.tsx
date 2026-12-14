import type { WorldSnapshot } from "@mos/client";
import { ComputerId, ProjectId, SpaceId } from "@mos/contracts";
import { ChipSelect, ContextChip } from "@mos/ui/components/chip-select";
import { useRouter } from "@tanstack/react-router";
import { Folder, FolderX, Layers } from "lucide-react";
import type { ReactNode } from "react";

import { computerIcon } from "../labels";
import { libraryIcon } from "../library/icons";
import { useWorld } from "../world";
import { setDraftPlace, type ChatTab } from "./tabs";

const none = "none";

const DraftContext = ({ tab, world }: { tab: ChatTab; world: WorldSnapshot }) => {
  const projects = [
    { value: none, label: "No project", icon: <FolderX /> },
    ...world.projects.map((project) => ({ value: project.id, label: project.name, icon: libraryIcon(project) })),
  ];
  const computers = world.computers.map((computer) => ({
    value: computer.id,
    label: computer.name,
    icon: computerIcon(computer),
    ...(computer.isThisComputer ? {} : { disabled: true, hint: "Chats run here for now" }),
  }));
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
        onValueChange={(value) => setDraftPlace(tab.id, { projectId: value === none ? null : ProjectId.parse(value) })}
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
        onValueChange={(value) => setDraftPlace(tab.id, { spaceId: value === none ? null : SpaceId.parse(value) })}
      />
    </div>
  );
};

const ChatLinks = ({ tab, world }: { tab: ChatTab; world: WorldSnapshot }) => {
  const router = useRouter();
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
      {computer ? (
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

export const ChatHeader = ({ tab, trailing }: { tab: ChatTab; trailing?: ReactNode }) => {
  const world = useWorld();
  return (
    <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 py-1.5">
      <h1 className="max-w-80 truncate text-body font-semibold">{tab.title}</h1>
      {tab.sessionId ? <ChatLinks tab={tab} world={world} /> : <DraftContext tab={tab} world={world} />}
      {trailing ? <div className="ml-auto flex shrink-0 items-center gap-1">{trailing}</div> : null}
    </header>
  );
};
