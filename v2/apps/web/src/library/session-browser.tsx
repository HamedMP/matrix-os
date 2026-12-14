import type { WorldSnapshot } from "@mos/client";
import { ActionMenu } from "@mos/ui/components/action-menu";
import { Button } from "@mos/ui/components/button";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { Select } from "@mos/ui/components/select";
import { TextField } from "@mos/ui/components/text-field";
import { useRouter } from "@tanstack/react-router";
import {
  ArrowDownUp,
  ChevronDown,
  ChevronRight,
  Layers,
  ListFilter,
  MessageSquare,
  Plus,
  Search,
  SquareTerminal,
} from "lucide-react";
import { useState } from "react";

import { openNewChat } from "../chat/open";
import { runNewTerminal } from "../terminal/keys";
import { libraryIcon } from "./icons";
import { openItem, type LiveItem } from "./live";
import { allComputers, scopeKey, setScope, type Scope } from "./scope";
import { sessionStatus } from "./session-details";
import {
  groups,
  querySessions,
  sessionKinds,
  sorts,
  type SessionFilter,
  type SessionGroup,
  type SessionKindFilter,
  type SessionSort,
} from "./session-query";

import { SessionTableRow } from "./session-table-row";

const pageSize = 25;
const statusOptions: readonly {
  readonly value: SessionFilter;
  readonly label: string;
  readonly icon: React.ReactNode;
}[] = [
  { value: "all", label: "All statuses", icon: <ListFilter /> },
  { value: "running", label: "Running", icon: <ListFilter /> },
  { value: "attention", label: "Needs attention", icon: <ListFilter /> },
  ...Object.entries(sessionStatus).flatMap(([value, label]) => {
    const status = (Object.keys(sessionStatus) as (keyof typeof sessionStatus)[]).find((key) => key === value);
    return status ? [{ value: status, label, icon: <ListFilter /> }] : [];
  }),
];
const scopeOptions = (
  world: WorldSnapshot,
): readonly { readonly scope: Scope; readonly label: string; readonly icon?: React.ReactNode }[] => [
  { scope: allComputers, label: "Everywhere" },
  ...world.computers.map((computer) => ({
    scope: { kind: "computer" as const, computerId: computer.id },
    label: computer.name,
  })),
  ...world.projects.map((project) => ({
    scope: { kind: "project" as const, projectId: project.id },
    label: project.name,
    icon: libraryIcon(project),
  })),
  ...world.spaces.map((space) => ({
    scope: { kind: "space" as const, spaceId: space.id },
    label: space.name,
    icon: libraryIcon(space),
  })),
];

export const SessionBrowser = ({
  world,
  items,
}: {
  readonly world: WorldSnapshot;
  readonly items: readonly LiveItem[];
}) => {
  const router = useRouter();
  const [scopeId, setScopeId] = useState("all");
  const [kind, setKind] = useState<SessionKindFilter>("all");
  const [status, setStatus] = useState<SessionFilter>("all");
  const [group, setGroup] = useState<SessionGroup>("Status");
  const [sort, setSort] = useState<SessionSort>("Recent");
  const [text, setText] = useState("");
  const [closed, setClosed] = useState<readonly string[]>([]);
  const [page, setPage] = useState(0);
  const options = scopeOptions(world);
  const scope = options.find((option) => scopeKey(option.scope) === scopeId)?.scope ?? allComputers;
  const result = querySessions(world, items, { scope, kind, status, group, sort, text });
  const visible = result.groups.flatMap(([label, rows]) => (group === "None" || !closed.includes(label) ? rows : []));
  const last = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  const current = Math.min(page, last);
  const pageItems = visible.slice(current * pageSize, (current + 1) * pageSize);
  const first = pageItems[0]?.item;
  const title =
    kind === "all" ? "Sessions" : (sessionKinds.find((option) => option.value === kind)?.label ?? "Sessions");
  const change =
    <T,>(setValue: (value: T) => void) =>
    (next: T) => {
      setPage(0);
      setValue(next);
    };
  return (
    <section
      aria-label="All sessions"
      className="flex size-full min-h-0 flex-col gap-3 overflow-y-auto px-6 pt-4.5 pb-8"
    >
      <div className="grid items-center gap-5 lg:grid-cols-2">
        <header className="flex min-w-0 items-center gap-1.5">
          <h1 className="text-title">{title}</h1>
          <span className="flex-1 text-caption text-muted-foreground tabular-nums">{result.rows.length}</span>
          <Select
            label="Session scope"
            hideLabel
            variant="chip"
            value={scopeKey(scope)}
            onValueChange={change(setScopeId)}
            options={options.map(({ scope: optionScope, label, icon }) => ({
              value: scopeKey(optionScope),
              label,
              icon,
            }))}
          />
          <ActionMenu
            label="New session"
            icon={<Plus />}
            heading="Start a session"
            empty="No computers available."
            actions={[
              {
                id: "chat",
                label: "New chat · ⌘N",
                icon: <MessageSquare />,
                onSelect: () => {
                  setScope(scope);
                  openNewChat(router, world);
                },
              },
              {
                id: "terminal",
                label: "New terminal · ⌘T",
                icon: <SquareTerminal />,
                onSelect: () => {
                  setScope(scope);
                  runNewTerminal(router, world);
                },
              },
            ]}
          />
        </header>
        <SegmentedControl label="Session kind" segments={sessionKinds} value={kind} onValueChange={change(setKind)} />
      </div>
      <div className="grid items-center gap-3 lg:grid-cols-2 lg:gap-5">
        <TextField
          label={`Find ${title.toLowerCase()}`}
          hideLabel
          icon={<Search />}
          placeholder={`Find ${title.toLowerCase()}…`}
          value={text}
          onValueChange={change(setText)}
          onKeyDown={(event) => {
            if (first && event.key === "Enter" && !event.nativeEvent.isComposing) openItem(router, first);
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <Select
            label="Filter"
            hideLabel
            variant="chip"
            value={status}
            onValueChange={change(setStatus)}
            options={statusOptions}
          />
          <Select
            label="Group by"
            hideLabel
            variant="chip"
            value={group}
            onValueChange={(next) => {
              change(setGroup)(next);
              setClosed([]);
            }}
            options={groups.map((value) => ({ value, label: `Group by · ${value}`, icon: <Layers /> }))}
          />
          <Select
            label="Sort by"
            hideLabel
            variant="chip"
            value={sort}
            onValueChange={change(setSort)}
            options={sorts.map((value) => ({ value, label: `Sort by · ${value}`, icon: <ArrowDownUp /> }))}
          />
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-xl table-fixed text-left text-small tabular-nums">
          <colgroup>
            <col className="w-5/12" />
            <col className="w-2/12" />
            <col className="w-1/8" />
            <col className="w-1/8" />
            <col />
          </colgroup>
          <thead className="text-caption text-muted-foreground">
            <tr className="h-7.5">
              {["Session", "Harness", "Active time", "Tokens", "Status"].map((label) => (
                <th scope="col" key={label} className="px-2 font-normal">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          {result.groups.map(([label, rows]) => {
            const collapsed = closed.includes(label);
            const showing = rows.filter((row) => pageItems.includes(row));
            if (!collapsed && showing.length === 0) return null;
            return (
              <tbody key={label}>
                {group === "None" ? null : (
                  <tr>
                    <td colSpan={5} className="h-row rounded-md bg-accent">
                      <Button
                        variant="ghost"
                        className="w-full"
                        type="button"
                        aria-expanded={!collapsed}
                        onClick={() => {
                          setPage(0);
                          setClosed((previous) =>
                            collapsed ? previous.filter((entry) => entry !== label) : [...previous, label],
                          );
                        }}
                      >
                        <span className="flex flex-1 items-center gap-1.5 text-small text-muted-foreground [&_svg]:size-3">
                          {collapsed ? <ChevronRight /> : <ChevronDown />}
                          {label} <span className="text-caption">{rows.length}</span>
                        </span>
                      </Button>
                    </td>
                  </tr>
                )}
                {showing.map(({ item, detail }) => (
                  <SessionTableRow key={item.id} item={item} detail={detail} onOpen={() => openItem(router, item)} />
                ))}
              </tbody>
            );
          })}
          {result.rows.length === 0 ? (
            <tbody>
              <tr>
                <td colSpan={5} className="px-2 py-8 text-center text-muted-foreground">
                  {items.length ? "No sessions match your search." : "Start a chat or terminal to see it here."}
                </td>
              </tr>
            </tbody>
          ) : null}
        </table>
      </div>
      {last > 0 ? (
        <footer className="flex items-center justify-end gap-2">
          <Button disabled={current === 0} onClick={() => setPage(current - 1)}>
            Previous
          </Button>
          <span className="text-small text-muted-foreground">
            {current + 1} of {last + 1}
          </span>
          <Button disabled={current === last} onClick={() => setPage(current + 1)}>
            Next
          </Button>
        </footer>
      ) : null}
    </section>
  );
};
