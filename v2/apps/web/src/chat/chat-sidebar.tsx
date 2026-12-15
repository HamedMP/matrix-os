import { ChipSelect } from "@mos/ui/components/chip-select";
import { ComputerTag } from "@mos/ui/components/computer-tag";
import { HarnessIcon, harnessNames } from "./driver";
import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { SearchInput } from "@mos/ui/components/search-field";
import { SessionTabRow } from "@mos/ui/components/session-tab-row";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link, useRouter } from "@tanstack/react-router";
import { Layers, LayoutList, MessageSquare, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useState, type KeyboardEvent } from "react";

import { useBindings } from "../keyboard/keymap";
import { computerIcon, computerShortName } from "../labels";
import { Finder } from "../library/finder";
import { useEffectiveScope } from "../library/live";
import { scopeName } from "../library/scoped-tabs";
import { scopeKey, setScope, type Scope } from "../library/scope";
import { closeSessionTab, publishVisibleTabs } from "../terminal/session-tabs";
import { QuickStarts } from "../terminal/sidebar-footer";
import { useWorld } from "../world";
import { chatState } from "./live";
import { RowActions } from "./row-actions";
import { openNewChat, showChat } from "./open";
import { chatTab, markRead, renameChat, subscribeChatTabs, useChatTabs, type ChatTab } from "./tabs";
import { useViewedChatTab } from "./tabs-section";

const navigateRows = (event: KeyboardEvent<HTMLElement>) => {
  if (event.defaultPrevented || !(event.target instanceof Element) || !event.currentTarget.contains(event.target))
    return;
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="button"]')];
  const index = rows.findIndex((row) => row === event.target);
  const next = index < 0 ? 0 : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
  if (rows[next]) {
    event.preventDefault();
    rows[next].focus();
  }
};

const useChatOrder = (order: readonly ChatTab[]) => {
  useLayoutEffect(() => {
    const sync = () =>
      publishVisibleTabs(order.flatMap(({ id }) => (chatTab(id)?.open ? [{ kind: "chat" as const, id }] : [])));
    sync();
    const stop = subscribeChatTabs(sync);
    return () => {
      stop();
    };
  }, [order]);
};

export const ChatSidebar = () => {
  const router = useRouter();
  const world = useWorld();
  const scope = useEffectiveScope();
  const tabs = useChatTabs();
  const viewed = useViewedChatTab();
  const current = tabs.find((tab) => tab.id === viewed);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState(["archive"]);
  const left = useBindings().session;
  const space = scope.kind === "space" ? world.spaces.find((item) => item.id === scope.spaceId) : undefined;
  const choices: Scope[] = [
    { kind: "all" },
    ...world.computers.map(({ id }) => ({ kind: "computer" as const, computerId: id })),
    ...world.projects.map(({ id }) => ({ kind: "project" as const, projectId: id })),
    ...world.spaces.map(({ id }) => ({ kind: "space" as const, spaceId: id })),
  ];
  const options = choices.map((choice) => {
    const computer = choice.kind === "computer" && world.computers.find((item) => item.id === choice.computerId);
    return {
      value: scopeKey(choice),
      label: scopeName(world, choice),
      icon: computer ? computerIcon(computer) : choice.kind === "all" ? <Layers /> : null,
    };
  });
  const changeScope = (value: string) => {
    const next = choices.find((item) => scopeKey(item) === value);
    if (next) setScope(next);
  };
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = tabs.filter((tab) => {
    if (scope.kind === "computer" && tab.computerId !== scope.computerId) return false;
    if (scope.kind === "project" && tab.projectId !== scope.projectId) return false;
    if (
      space &&
      tab.spaceId !== space.id &&
      !(tab.sessionId && space.sessionIds.includes(tab.sessionId)) &&
      !(tab.projectId && space.projectIds.includes(tab.projectId))
    )
      return false;
    const project = world.projects.find((item) => item.id === tab.projectId);
    const computer = world.computers.find((item) => item.id === tab.computerId);
    if (!query.trim()) return true;
    const loaded = tab.sessionId ? chatState(tab.sessionId) : null;
    const text = [
      tab.checkout?.branch,
      loaded?.session?.branch,
      tab.title,
      project?.name,
      computer?.name,
      tab.driver ? harnessNames[tab.driver] : tab.harness && harnessNames[tab.harness],
      tab.status,
      tab.unread && "unread",
      !tab.open && "archived",
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return words.every(
      (word) =>
        text.includes(word) ||
        loaded?.items.some(
          (item) =>
            (item.type === "user_message" || item.type === "assistant_message") &&
            item.text.toLowerCase().includes(word),
        ),
    );
  });
  const projects = world.projects.filter((project) =>
    scope.kind === "project"
      ? project.id === scope.projectId
      : scope.kind === "computer"
        ? project.locations.some((location) => location.computerId === scope.computerId) ||
          matches.some((tab) => tab.projectId === project.id)
        : !space || space.projectIds.includes(project.id) || matches.some((tab) => tab.projectId === project.id),
  );
  const groups = [
    { key: "pinned", label: "Pinned", rows: matches.filter((tab) => tab.open && tab.pinned) },
    ...projects.map((project) => ({
      key: project.id,
      label: project.name,
      rows: matches.filter((tab) => tab.open && !tab.pinned && tab.projectId === project.id),
    })),
    {
      key: "none",
      label: "No project",
      rows: matches.filter(
        (tab) => tab.open && !tab.pinned && !projects.some((project) => project.id === tab.projectId),
      ),
    },
    { key: "archive", label: "Archived", rows: matches.filter((tab) => !tab.open) },
  ].filter((group) => group.rows.length || (!query.trim() && group.key.startsWith("prj_")));
  const expanded = (key: string) => !collapsed.includes(key);
  const order = groups.flatMap((group) => (expanded(group.key) && group.key !== "archive" ? group.rows : []));
  useChatOrder(order);
  useEffect(() => {
    if (!current?.unread) return;
    const read = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) markRead(current.id);
    };
    read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [current]);
  const row = (tab: ChatTab, rows: readonly ChatTab[]) => {
    const computer = world.computers.find((item) => item.id === tab.computerId);
    const index = order.indexOf(tab);
    const active = tab.id === viewed;
    return (
      <RowActions key={tab.id} tab={tab} rows={rows} selected={active}>
        <SessionTabRow
          pinned={!!tab.pinned}
          icon={tab.driver || tab.harness ? <HarnessIcon harness={tab.driver ?? tab.harness} /> : <MessageSquare />}
          label={tab.title}
          selected={active}
          meta={
            <>
              {tab.unread ? (
                <span role="img" aria-label="Unread" title="Unread" className="size-1.5 rounded-full bg-foreground" />
              ) : null}
              {tab.status !== "idle" && tab.status !== "done" ? (
                <span
                  title={tab.status === "needs-you" ? "Needs you" : tab.status === "working" ? "Working" : "Failed"}
                >
                  <StatusDot status={tab.status} />
                </span>
              ) : null}
              {scope.kind !== "computer" && computer ? (
                <ComputerTag name={computerShortName(computer)} icon={computerIcon(computer)} title={computer.name} />
              ) : null}
            </>
          }
          onSelect={() => {
            setQuery("");
            void showChat(router, tab.id);
          }}
          onRename={(name) => renameChat(tab.id, name)}
          {...(index >= 0 && index < 9 ? { numberHint: left + (index + 1) } : {})}
          {...(tab.open
            ? {
                onClose: () => closeSessionTab(router, world, { kind: "chat", id: tab.id }),
                closeLabel: "Archive " + tab.title,
                ...(active ? { closeHint: left + "W" } : {}),
              }
            : {})}
        />
      </RowActions>
    );
  };
  return (
    <nav aria-label="Chats" className="flex min-h-0 w-full flex-col gap-1 px-2 pt-0.5 pb-2" onKeyDown={navigateRows}>
      <div data-finder-anchor="">
        <SearchInput
          label="Search chats"
          placeholder="Search chats"
          shortcut="⌘K"
          value={query}
          onValueChange={(value) => {
            setQuery(value);
            setCollapsed(value.trim() ? [] : ["archive"]);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setQuery("");
            const first = order[0] ?? matches[0];
            if (event.key === "Enter" && first) {
              setQuery("");
              void showChat(router, first.id);
            }
          }}
        />
      </div>
      <div className="flex items-center justify-between">
        <ChipSelect
          label="Chat scope"
          options={options}
          value={scopeKey(scope)}
          onValueChange={changeScope}
          tone="quiet"
        />
        <IconButton label="New chat · ⌘N" size="sm" icon={<Plus />} onClick={() => openNewChat(router, world)} />
      </div>
      <SidebarRow
        icon={<LayoutList />}
        label="All sessions"
        render={<Link to="/computers" search={{ view: "work" }} />}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto border-t border-border pt-2">
        {groups.map(({ key, label, rows }) => {
          const project = projects.find((item) => item.id === key);
          return (
            <section key={key} aria-label={label} className="flex shrink-0 flex-col gap-0.5">
              <SectionHeader
                label={label}
                count={rows.length}
                expanded={expanded(key)}
                onToggle={() =>
                  setCollapsed((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
                }
                actions={
                  project ? (
                    <IconButton
                      label={"New chat in " + label + " · ↵"}
                      size="sm"
                      icon={<Plus />}
                      onClick={() => {
                        setCollapsed((prev) => prev.filter((item) => item !== key));
                        setQuery("");
                        openNewChat(router, world, project.id);
                      }}
                    />
                  ) : null
                }
              />
              {expanded(key) ? rows.map((tab) => row(tab, rows)) : null}
            </section>
          );
        })}
        {!matches.length ? (
          <p className="px-2 text-small text-muted-foreground">
            {query ? (
              "No matching chats."
            ) : (
              <>
                Start a chat with <Kbd>⌘N</Kbd>.
              </>
            )}
          </p>
        ) : null}
      </div>
      <p className="px-2 text-caption text-muted-foreground">↑↓ Navigate · F2 Rename · {left}W Archive</p>
      <QuickStarts />
      <Finder />
    </nav>
  );
};
