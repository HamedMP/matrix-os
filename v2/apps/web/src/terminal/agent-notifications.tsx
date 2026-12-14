import { useAllItems, useFactsByComputer, openItem } from "../library/live";
import type { SessionId, TerminalFacts } from "@mos/contracts";
import { agentName } from "./agents";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef } from "react";

import { deliver } from "../notifications/deliver";
import { currentViewedSession } from "../notifications/notify";
import { planFor, type Subject } from "../notifications/plan";
import { currentNotificationPreferences } from "../notifications/preferences";
import { windowFocused } from "../notifications/system";
import { createWatcher, type Watcher } from "../notifications/transitions";
import { placeOfMatch } from "../keyboard/navigation";
import { useWorld } from "../world";
import { workspaceKeyOf } from "./actions";
import { paneAgent, paneName } from "./facts";
import { focusPane, selectedTab, workspaceOf } from "./store";

type Router = ReturnType<typeof useRouter>;

const delayMs = 1000;

const observed = (facts: readonly TerminalFacts[]) =>
  facts.flatMap((entry) => {
    const agent = paneAgent(entry);
    return agent ? [{ id: entry.sessionId, kind: "agent" as const, status: agent.status }] : [];
  });

const viewedTerminal = (router: Router): SessionId | null => {
  const match = router.state.matches.at(-1);
  if (Reflect.get(match?.search ?? {}, "view") !== undefined) return null;
  const place = placeOfMatch(match);
  const key =
    place?.kind === "computer"
      ? workspaceKeyOf(place.computerId)
      : place?.kind === "space"
        ? "space:" + place.spaceId
        : null;
  if (!key) return null;
  const workspace = workspaceOf(key);
  const tab = selectedTab(workspace);
  return (tab && workspace.panes[tab.focused]?.sessionId) ?? null;
};

export const AgentNotifications = () => {
  const world = useWorld();
  const router = useRouter();
  const items = useAllItems();
  const byComputer = useFactsByComputer();
  const facts = useMemo(
    () => [
      ...new Map(
        world.computers.flatMap((computer) => byComputer(computer.id)).map((fact) => [fact.sessionId, fact]),
      ).values(),
    ],
    [world.computers, byComputer],
  );
  const latest = useRef({ world, facts, items });
  const watcher = useRef<Watcher | null>(null);

  useEffect(() => {
    const now = () => latest.current;
    const locate = (sessionId: SessionId) => {
      const item = now().items.find((candidate) => candidate.sessionIds.includes(sessionId));
      if (!item) return undefined;
      const computer = now().world.computers.find((c) => c.id === item.computerId);
      const key = item.tab?.kind === "terminal" ? item.tab.key : undefined;
      const pane = key ? Object.values(workspaceOf(key).panes).find((p) => p.sessionId === sessionId) : undefined;
      return { item, computer, key, pane };
    };
    const jump = (sessionId: SessionId) => {
      const found = locate(sessionId);
      if (!found) return;
      openItem(router, found.item);
      if (found.key && found.pane) focusPane(found.key, found.pane.id);
    };
    const subject = (sessionId: SessionId, event: Subject["event"]): Subject | null => {
      const entry = now().facts.find((candidate) => candidate.sessionId === sessionId);
      const agent = paneAgent(entry);
      if (!entry || !agent) return null;
      const found = locate(sessionId);
      const pane = found?.pane;
      const detail = [agent.detail, agentName(entry), found?.computer?.name].filter(Boolean).join(" · ");
      return {
        sessionId,
        event,
        name: pane ? paneName(pane, entry) : entry.title || agentName(entry),
        detail,
      };
    };
    const created = createWatcher({
      delayMs,
      timers: { set: (run, ms) => window.setTimeout(run, ms), clear: (handle) => window.clearTimeout(handle) },
      statusOf: (sessionId) => observed(now().facts).find((session) => session.id === sessionId)?.status,
      flush: (due) => {
        const subjects = due.flatMap((item) => subject(item.sessionId, item.event) ?? []);
        const plan = planFor(subjects, {
          preferences: currentNotificationPreferences(),
          windowFocused: windowFocused(),
          viewedSessionId: currentViewedSession() ?? viewedTerminal(router),
        });
        deliver(plan, jump);
      },
    });
    created.observe(observed(now().facts));
    watcher.current = created;
    return () => {
      created.dispose();
      watcher.current = null;
    };
  }, [router]);

  useEffect(() => {
    latest.current = { world, facts, items };
    watcher.current?.observe(observed(facts));
  }, [world, facts, items]);

  return null;
};
