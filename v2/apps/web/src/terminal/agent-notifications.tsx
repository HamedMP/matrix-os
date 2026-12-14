import type { WorldSnapshot } from "@mos/client";
import type { SessionId, TerminalFacts } from "@mos/contracts";
import { harnessNames } from "@mos/ui/components/harness-icon";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { deliver } from "../notifications/deliver";
import { currentViewedSession } from "../notifications/notify";
import { planFor, type Subject } from "../notifications/plan";
import { currentNotificationPreferences } from "../notifications/preferences";
import { windowFocused } from "../notifications/system";
import { createWatcher, type Watcher } from "../notifications/transitions";
import { placeOfMatch } from "../keyboard/navigation";
import { useWorld } from "../world";
import { thisComputer, workspaceKeyOf } from "./actions";
import { paneAgent, paneName, useTerminalFacts } from "./facts";
import { focusPane, selectedTab, selectTab, workspaceOf } from "./store";
import { panesOf } from "./tree";

type Router = ReturnType<typeof useRouter>;

const delayMs = 1000;

const observed = (facts: readonly TerminalFacts[]) =>
  facts.flatMap((entry) => {
    const agent = paneAgent(entry);
    return agent ? [{ id: entry.sessionId, kind: "agent" as const, status: agent.status }] : [];
  });

const locate = (world: WorldSnapshot, sessionId: SessionId) => {
  const computer = thisComputer(world);
  if (!computer) return undefined;
  const key = workspaceKeyOf(computer.id);
  const workspace = workspaceOf(key);
  const paneId = Object.values(workspace.panes).find((pane) => pane.sessionId === sessionId)?.id;
  const tab = paneId ? workspace.tabs.find((entry) => panesOf(entry.tree).includes(paneId)) : undefined;
  return { computer, key, paneId, tab };
};

const viewedTerminal = (router: Router, world: WorldSnapshot): SessionId | null => {
  const computer = thisComputer(world);
  const place = placeOfMatch(router.state.matches.at(-1));
  if (!computer || place?.kind !== "computer" || place.computerId !== computer.id) return null;
  const workspace = workspaceOf(workspaceKeyOf(computer.id));
  const tab = selectedTab(workspace);
  return (tab && workspace.panes[tab.focused]?.sessionId) ?? null;
};

export const AgentNotifications = () => {
  const world = useWorld();
  const router = useRouter();
  const facts = useTerminalFacts();
  const latest = useRef({ world, facts });
  const watcher = useRef<Watcher | null>(null);

  useEffect(() => {
    const now = () => latest.current;
    const jump = (sessionId: SessionId) => {
      const found = locate(now().world, sessionId);
      if (!found) return;
      if (found.tab && found.paneId) {
        selectTab(found.key, found.tab.id);
        focusPane(found.key, found.paneId);
      }
      void router.navigate({ to: "/computers/$computerId", params: { computerId: found.computer.id } });
    };
    const subject = (sessionId: SessionId, event: Subject["event"]): Subject | null => {
      const entry = now().facts.find((candidate) => candidate.sessionId === sessionId);
      const agent = paneAgent(entry);
      if (!entry || !agent) return null;
      const found = locate(now().world, sessionId);
      const pane = found?.paneId ? workspaceOf(found.key).panes[found.paneId] : undefined;
      const detail = [agent.detail, harnessNames[agent.harness], found?.computer.name].filter(Boolean).join(" · ");
      return {
        sessionId,
        event,
        name: pane ? paneName(pane, entry) : entry.title || harnessNames[agent.harness],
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
          viewedSessionId: currentViewedSession() ?? viewedTerminal(router, now().world),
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
    latest.current = { world, facts };
    watcher.current?.observe(observed(facts));
  }, [world, facts]);

  return null;
};
