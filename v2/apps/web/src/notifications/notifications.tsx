import type { WorldSnapshot } from "@mos/client";
import type { SessionId } from "@mos/contracts";
import { Toaster } from "@mos/ui/components/toaster";
import { toast } from "@mos/ui/lib/toast";
import { useEffect, useRef } from "react";

import { openChatSession } from "../chat/open";
import { openLiveSession } from "../computers/open-live";
import { computersPort } from "../computers/use-computers";
import { router } from "../router";
import { useWorld } from "../world";
import { deliver } from "./deliver";
import { currentViewedSession } from "./notify";
import { planFor, type Subject } from "./plan";
import { currentNotificationPreferences } from "./preferences";
import { playSound } from "./sounds";
import { listenForSystemClicks, windowFocused } from "./system";
import { createWatcher, type Due, type Watcher } from "./transitions";

const delayMs = 1000;

const subjectFor = (world: WorldSnapshot, due: Due): Subject | null => {
  const session = world.sessions.find((candidate) => candidate.id === due.sessionId);
  if (!session) return null;
  const project = world.projects.find((candidate) => candidate.id === session.projectId);
  const computer = world.computers.find((candidate) => candidate.id === session.computerId);
  const detail = [session.harness ?? session.kind, project?.name, computer?.name].filter(Boolean).join(" · ");
  return { sessionId: session.id, event: due.event, name: session.title, detail };
};

const jumpTo = (world: () => WorldSnapshot) => (sessionId: SessionId) => {
  const session = world().sessions.find((candidate) => candidate.id === sessionId);
  if (!session) return;
  if (session.id.startsWith("ses_live-") && openLiveSession(router, computersPort().snapshot(), session)) return;
  if (session.kind === "chat" && openChatSession(router, session.id)) return;
  if (session.projectId) {
    void router.navigate({ to: "/projects/$projectId", params: { projectId: session.projectId } });
    return;
  }
  void router.navigate({ to: "/computers/$computerId", params: { computerId: session.computerId } });
};

const showSamples = () => {
  toast({
    title: "fix-ci needs you",
    body: "claude wants to run bun run test",
    tone: "needs-you",
    action: { label: "Review", onSelect: () => undefined },
  });
  toast({
    title: "fix-ci finished",
    body: "claude · Main computer",
    tone: "done",
    action: { label: "Open", onSelect: () => undefined },
  });
  toast({
    title: "deploy failed",
    body: "codex stopped with an error",
    tone: "failed",
    action: { label: "Open", onSelect: () => undefined },
  });
  toast({ title: "Copied", body: "Path copied to the clipboard.", tone: "info" });
  playSound(currentNotificationPreferences().events["needs-you"].sound, currentNotificationPreferences().volume);
};

declare global {
  interface Window {
    __mosNotifyTest?: () => void;
  }
}

export const Notifications = () => {
  const world = useWorld();
  const latest = useRef(world);
  const watcher = useRef<Watcher | null>(null);

  useEffect(() => {
    const snapshot = () => latest.current;
    const jump = jumpTo(snapshot);
    const created = createWatcher({
      includeLive: true,
      delayMs,
      timers: { set: (run, ms) => window.setTimeout(run, ms), clear: (handle) => window.clearTimeout(handle) },
      statusOf: (sessionId) => snapshot().sessions.find((session) => session.id === sessionId)?.status,
      flush: (due) => {
        const subjects = due.flatMap((item) => subjectFor(snapshot(), item) ?? []);
        const plan = planFor(subjects, {
          preferences: currentNotificationPreferences(),
          windowFocused: windowFocused(),
          viewedSessionId: currentViewedSession(),
        });
        deliver(plan, jump);
      },
    });
    created.observe(snapshot().sessions);
    watcher.current = created;
    const stopClicks = listenForSystemClicks();
    if (import.meta.env.DEV) window.__mosNotifyTest = showSamples;
    return () => {
      created.dispose();
      watcher.current = null;
      stopClicks?.();
    };
  }, []);

  useEffect(() => {
    latest.current = world;
    watcher.current?.observe(world.sessions);
  }, [world]);

  return <Toaster />;
};
