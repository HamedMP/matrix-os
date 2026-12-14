import { Button } from "@mos/ui/components/button";
import type { Computer, Project, ProjectLocation } from "@mos/contracts";
import { Card } from "@mos/ui/components/card";
import { IconButton } from "@mos/ui/components/icon-button";
import { toast } from "@mos/ui/lib/toast";
import { useRouter } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Folder, GitBranch, GitFork, MessageSquare, SquareTerminal } from "lucide-react";
import { useState } from "react";

import { showChat } from "../chat/open";
import { newChatTab } from "../chat/tabs";
import { isRemoteComputer } from "../computers/use-computers";
import { computerIcon, computerMeta, plural } from "../labels";
import { workspaceKeyOf } from "../terminal/actions";
import { home } from "../terminal/facts";
import { openTab, workspaceOf } from "../terminal/store";
import { useTerminals, useWorld } from "../world";
import { useAllItems, type LiveItem } from "./live";
import { ItemRow, Quiet } from "./place-lists";

type Router = ReturnType<typeof useRouter>;

const clean = (path: string) => home(path).replace(/\/+$/, "");

const checkoutOf = (item: LiveItem, project: Project) => {
  const locations = project.locations.filter((location) => location.computerId === item.computerId);
  if (!item.cwd)
    return (
      (item.branch ? locations.find((location) => item.branch === location.branch) : undefined) ??
      locations.find((location) => location.git?.kind !== "worktree")
    );
  const path = clean(item.cwd);
  return locations
    .filter((location) => path === clean(location.path) || path.startsWith(`${clean(location.path)}/`))
    .toSorted((a, b) => b.path.length - a.path.length)[0];
};

const sync = (location: ProjectLocation) => {
  const git = location.git;
  if (!git) return "";
  const parts = [
    git.ahead ? `↑${git.ahead} ahead` : "",
    git.behind ? `↓${git.behind} behind` : "",
    git.changed ? `${git.changed} changed` : "",
  ].filter(Boolean);
  return parts.join(" · ") || (git.ahead === 0 && git.behind === 0 ? "Up to date" : "");
};

const openTerminalHere = async (router: Router, location: ProjectLocation) => {
  const key = workspaceKeyOf(location.computerId);
  if (workspaceOf(key).tabs.length >= 32) {
    toast({ title: "Close a terminal tab before opening another", tone: "failed" });
    return;
  }
  openTab(key, { id: `pane-${crypto.randomUUID()}`, sessionId: null, title: "", cwd: location.path });
  await router.navigate({ to: "/computers/$computerId", params: { computerId: location.computerId } });
};

const CheckoutRow = ({
  computer,
  project,
  location,
  items,
}: {
  readonly computer: Computer;
  readonly project: Project;
  readonly location: ProjectLocation;
  readonly items: readonly LiveItem[];
}) => {
  const router = useRouter();
  const world = useWorld();
  const terminals = useTerminals();
  const [expanded, setExpanded] = useState(false);
  const local = computer.isThisComputer;
  const remote = isRemoteComputer(computer.id);
  const online = local || computer.reachability === "online";
  const canChat = local && project.locations.find((entry) => entry.computerId === computer.id) === location;
  const canTerminal = online && (remote || (local && terminals.availability === "desktop"));
  const status = online ? sync(location) : computerMeta(computer);
  const worktree = location.git?.kind === "worktree";
  const ids = new Map(items.flatMap((item) => item.sessionIds.map((id) => [id, item] as const)));
  const children = Map.groupBy(items, (item) =>
    item.parentId && ids.get(item.parentId) !== item ? item.parentId : null,
  );
  const emitted = new Set<string>();
  const row = (item: LiveItem, depth: number): React.ReactNode => {
    if (emitted.has(item.id)) return null;
    emitted.add(item.id);
    return (
      <div key={item.id} className={depth ? "ml-4 border-l border-border pl-1" : undefined}>
        <ItemRow item={item} world={world} showComputer={false} />
        {depth < 8
          ? item.sessionIds.flatMap((id) => children.get(id) ?? []).map((child) => row(child, depth + 1))
          : null}
      </div>
    );
  };
  return (
    <div className="border-t border-border">
      <div className="flex min-h-15 items-center gap-3">
        <Button
          variant="ghost"
          className="min-w-0 flex-1"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 text-left [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
            {expanded ? <ChevronDown /> : <ChevronRight />}
            {worktree ? <GitFork /> : <Folder />}
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-center gap-2 text-small font-medium">
                {worktree ? "Worktree" : "Project root"}
                {location.branch ? (
                  <span className="flex min-w-0 items-center gap-1 font-normal [&_svg]:size-3 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
                    <GitBranch />
                    <span className="truncate">{location.branch}</span>
                  </span>
                ) : null}
              </span>
              <span className="truncate text-caption text-muted-foreground">{location.path}</span>
            </span>
          </span>
        </Button>
        <span className="text-right text-caption text-muted-foreground tabular-nums">
          {status}
          {location.git?.baseBranch ? <span className="block">from {location.git.baseBranch}</span> : null}
        </span>
        <span className="min-w-18 text-right text-small text-muted-foreground tabular-nums">
          {plural(items.length, "session")}
        </span>
        <span className="flex min-w-14 items-center justify-end gap-2">
          {canChat ? (
            <IconButton
              size="sm"
              label={`New chat in ${location.path} · ⌘N`}
              icon={<MessageSquare />}
              onClick={() => {
                const tab = newChatTab({ computerId: computer.id, projectId: project.id, spaceId: null });
                if (!tab)
                  return toast({
                    title: "Too many open chats",
                    body: "Archive a chat before starting another.",
                    tone: "info",
                  });
                void showChat(router, tab.id);
              }}
            />
          ) : null}
          {canTerminal ? (
            <IconButton
              size="sm"
              label={`New terminal in ${location.path} · ⌘T`}
              icon={<SquareTerminal />}
              onClick={() => void openTerminalHere(router, location)}
            />
          ) : null}
        </span>
      </div>
      {expanded ? (
        <div className="pb-2 pl-6">
          {items.length ? (
            <>
              {items.filter((item) => !item.parentId || !ids.has(item.parentId)).map((item) => row(item, 0))}
              {items.map((item) => row(item, 0))}
            </>
          ) : (
            <Quiet>No sessions in this checkout yet.</Quiet>
          )}
        </div>
      ) : null}
    </div>
  );
};

export const Checkouts = ({ project }: { readonly project: Project }) => {
  const world = useWorld();
  const items = useAllItems().filter((item) => item.projectId === project.id);
  const byLocation = Map.groupBy(items, (item) => checkoutOf(item, project));
  const groups = Map.groupBy(project.locations, (location) => location.computerId);
  return [...groups].map(([computerId, locations]) => {
    const computer = world.computers.find((entry) => entry.id === computerId);
    if (!computer)
      return (
        <Card key={computerId}>
          <Quiet>This checkout’s computer is unavailable.</Quiet>
        </Card>
      );
    return (
      <Card key={computer.id}>
        <h2 className="flex h-row items-center gap-2 px-1 text-small font-semibold [&>svg]:size-4">
          {computerIcon(computer)}
          {computer.name}
        </h2>
        {locations.map((location) => (
          <CheckoutRow
            key={location.path}
            computer={computer}
            location={location}
            project={project}
            items={byLocation.get(location) ?? []}
          />
        ))}
      </Card>
    );
  });
};
