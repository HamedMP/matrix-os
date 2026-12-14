import type { WorldSnapshot } from "@mos/client";
import type { AiAccount, Computer, Project, Space } from "@mos/contracts";
import { Card } from "@mos/ui/components/card";
import { ListRow } from "@mos/ui/components/list-row";
import { ComputerTag } from "@mos/ui/components/computer-tag";
import { harnessNames } from "@mos/ui/components/harness-icon";
import { StatusPill, type Status } from "@mos/ui/components/status";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, GitBranch, UserRound } from "lucide-react";
import type { ReactNode } from "react";

import { computerIcon, computerMeta, computerShortName, plural } from "../labels";
import { libraryIcon } from "./icons";
import { openItem, type LiveItem } from "./live";
import type { View } from "./place-pages";
import { sessionDetails } from "./session-details";

const urgency: Readonly<Record<Status, number>> = { "needs-you": 0, failed: 1, working: 2, idle: 3, done: 4 };

export const byUrgency = (items: readonly LiveItem[]) =>
  items.toSorted((a, b) => urgency[a.status] - urgency[b.status]);

type Jump = { readonly label: string; readonly view: View; readonly onJump?: () => void };

/** A link to one of the current place's pages, keeping the rest of the address. */
export const ViewLink = ({
  view,
  onClick,
  className,
  children,
}: {
  readonly view: View;
  readonly onClick?: (() => void) | undefined;
  readonly className: string;
  readonly children: ReactNode;
}) => (
  <Link
    to="."
    search={(previous: Record<string, unknown>) => ({ ...previous, view })}
    onClick={onClick}
    className={className}
  >
    {children}
  </Link>
);

/** A card with a title and an optional "View all →" link to the page that lists everything. */
export const PanelCard = ({
  title,
  jump,
  children,
}: {
  readonly title: string;
  readonly jump?: Jump;
  readonly children: ReactNode;
}) => (
  <Card
    title={title}
    action={
      jump ? (
        <ViewLink
          view={jump.view}
          onClick={jump.onJump}
          className="flex items-center gap-0.5 rounded-sm text-caption text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
        >
          {jump.label}
          <ArrowRight aria-hidden="true" />
        </ViewLink>
      ) : undefined
    }
  >
    {children}
  </Card>
);

export const Quiet = ({ children }: { readonly children: ReactNode }) => (
  <p className="py-2 text-small text-pretty text-muted-foreground">{children}</p>
);

type ItemRowProps = {
  readonly item: LiveItem;
  readonly world: WorldSnapshot;
  readonly showComputer: boolean;
  readonly agentProject?: boolean;
  readonly showSpace?: boolean;
};

/** A session: mark, title, what it is, the computer when several mix, and its state. */
export const ItemRow = ({ item, world, showComputer, agentProject = false, showSpace = false }: ItemRowProps) => {
  const router = useRouter();
  const detail = sessionDetails(world, item);
  const { computer } = detail;
  const space = showSpace ? detail.spaces[0] : undefined;
  return (
    <ListRow
      icon={item.mark}
      label={item.title}
      description={agentProject && item.kind === "agent" ? `${detail.project} · ${detail.display}` : detail.display}
      title={item.title}
      onClick={() => openItem(router, item)}
      meta={
        <>
          {item.branch ? <ComputerTag name={item.branch} icon={<GitBranch />} /> : null}
          {space ? <ComputerTag name={space.name} icon={libraryIcon(space)} /> : null}
          {showComputer && computer ? (
            <ComputerTag name={computerShortName(computer)} icon={computerIcon(computer)} title={computer.name} />
          ) : null}
          <StatusPill status={item.status} />
        </>
      }
    />
  );
};

type LinkTarget =
  | { readonly kind: "project"; readonly project: Project }
  | { readonly kind: "computer"; readonly computer: Computer };

const groupClass =
  "flex w-fit max-w-full items-center gap-1.5 rounded-sm text-small text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0";

export const linkTo = (target: LinkTarget) =>
  target.kind === "project"
    ? ({ to: "/projects/$projectId", params: { projectId: target.project.id } } as const)
    : ({
        to: "/computers/$computerId",
        params: { computerId: target.computer.id },
        search: { view: "overview" },
      } as const);

type ItemListProps = {
  readonly items: readonly LiveItem[];
  readonly world: WorldSnapshot;
  readonly group: "project" | "computer" | "none";
  readonly showComputer: boolean;
  readonly empty: string;
};

/** Sessions, grouped under the project or computer they belong to, as in the prototype's Live now. */
export const ItemList = ({ items, world, group, showComputer, empty }: ItemListProps) => {
  if (items.length === 0) return <Quiet>{empty}</Quiet>;
  if (group === "none")
    return items.map((item) => (
      <ItemRow key={item.id} item={item} world={world} showComputer={showComputer} agentProject />
    ));
  const keys = [...new Set(items.map((item) => (group === "project" ? item.projectId : item.computerId)))];
  return keys.map((key) => {
    const rows = items.filter((item) => (group === "project" ? item.projectId : item.computerId) === key);
    const project = group === "project" ? world.projects.find((candidate) => candidate.id === key) : undefined;
    const computer = group === "computer" ? world.computers.find((candidate) => candidate.id === key) : undefined;
    const target = project
      ? linkTo({ kind: "project", project })
      : computer
        ? linkTo({ kind: "computer", computer })
        : undefined;
    return (
      <div key={key ?? "none"} className="flex flex-col">
        {target ? (
          <Link {...target} className={groupClass}>
            <span className="truncate">{project?.name ?? computer?.name}</span>
            <span className="text-faint-foreground tabular-nums">{rows.length}</span>
          </Link>
        ) : (
          <span className={groupClass}>
            <span className="truncate">No project</span>
            <span className="text-faint-foreground tabular-nums">{rows.length}</span>
          </span>
        )}
        {rows.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            world={world}
            showComputer={showComputer}
            showSpace={group === "computer"}
          />
        ))}
      </div>
    );
  });
};

type ResourceProps = {
  readonly icon: ReactNode;
  readonly label: string;
  readonly detail: string;
  readonly trailing?: ReactNode;
  readonly link:
    | ReturnType<typeof linkTo>
    | { readonly to: "/spaces/$spaceId"; readonly params: { spaceId: Space["id"] } };
};

/** A row in a side card: icon, name, one line of detail, and an arrow that says it opens the place. */
export const ResourceRow = ({ icon, label, detail, trailing, link }: ResourceProps) => (
  <Link
    {...link}
    className="group/row flex min-h-11 items-center gap-2.5 rounded-sm px-0.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
  >
    {icon}
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-small text-foreground">{label}</span>
      <span className="truncate text-caption text-muted-foreground tabular-nums">{detail}</span>
    </span>
    {trailing ?? <ArrowUpRight aria-hidden="true" className="opacity-60" />}
  </Link>
);

export const ComputerRows = ({
  computers,
  items,
}: {
  readonly computers: readonly Computer[];
  readonly items: readonly LiveItem[];
}) =>
  computers.length === 0 ? (
    <Quiet>Computers show up here once something runs on them.</Quiet>
  ) : (
    computers.map((computer) => {
      const count = items.filter((item) => item.computerId === computer.id).length;
      const online = computer.isThisComputer || computer.reachability === "online";
      return (
        <ResourceRow
          key={computer.id}
          icon={computerIcon(computer)}
          label={computer.name}
          detail={online ? plural(count, "session") : computerMeta(computer)}
          link={linkTo({ kind: "computer", computer })}
        />
      );
    })
  );

export const ProjectRows = ({
  projects,
  items,
  computer,
  fromSavedTabs = false,
}: {
  readonly projects: readonly Project[];
  readonly items: readonly LiveItem[];
  readonly computer: Computer | undefined;
  readonly fromSavedTabs?: boolean;
}) =>
  projects.length === 0 ? (
    <Quiet>No project folders here yet. Add one from Projects, or run matrix open in a folder.</Quiet>
  ) : (
    projects.map((project) => {
      const at = computer ? project.locations.find((location) => location.computerId === computer.id) : undefined;
      const count = items.filter((item) => item.projectId === project.id).length;
      const detail = at
        ? [at.path, at.branch].filter(Boolean).join(" · ")
        : fromSavedTabs && count > 0
          ? `From saved tabs · ${plural(count, "session")}`
          : `${plural(count, "session")} · ${plural(new Set(project.locations.map((location) => location.computerId)).size, "computer")}`;
      return (
        <ResourceRow
          key={project.id}
          icon={libraryIcon(project)}
          label={project.name}
          detail={detail}
          link={linkTo({ kind: "project", project })}
        />
      );
    })
  );

export const SpaceRows = ({ spaces, world }: { readonly spaces: readonly Space[]; readonly world: WorldSnapshot }) =>
  spaces.length === 0 ? (
    <Quiet>Not in a Space yet. Spaces group the tabs, projects and computers of one piece of work.</Quiet>
  ) : (
    spaces.map((space) => {
      const computers = new Set(
        world.sessions.filter((session) => space.sessionIds.includes(session.id)).map((session) => session.computerId),
      );
      if (space.startIn) computers.add(space.startIn.computerId);
      return (
        <ResourceRow
          key={space.id}
          icon={libraryIcon(space)}
          label={space.name}
          detail={`${plural(space.sessionIds.length, "tab")} across ${plural(computers.size, "computer")}`}
          link={{ to: "/spaces/$spaceId", params: { spaceId: space.id } }}
        />
      );
    })
  );

export const AccountRows = ({ accounts }: { readonly accounts: readonly AiAccount[] }) =>
  accounts.length === 0 ? (
    <Quiet>No AI accounts yet. Sign in to an agent in a terminal and it shows up here.</Quiet>
  ) : (
    accounts.map((account) => (
      <div
        key={account.id}
        className="flex min-h-11 items-center gap-2.5 px-2 [&>svg]:size-4 [&>svg]:text-muted-foreground"
      >
        <UserRound aria-hidden="true" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-body">{account.label}</span>
          <span className="truncate text-caption text-muted-foreground">
            {account.harness in harnessNames
              ? harnessNames[account.harness as keyof typeof harnessNames]
              : account.harness}
          </span>
        </span>
      </div>
    ))
  );
