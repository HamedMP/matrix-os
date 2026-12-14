import {
  defaultNotificationPreferences,
  parseNotificationPreferences,
  SessionId,
  type AgentEvent,
  type NotificationPreferences,
} from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { planFor, type PlanContext, type Subject } from "./plan";

const subject = (key: string, event: AgentEvent): Subject => ({
  sessionId: SessionId.parse(`ses_${key}`),
  event,
  name: key,
  detail: `claude · ${key}`,
});

const context = (patch: Partial<PlanContext> = {}): PlanContext => ({
  preferences: defaultNotificationPreferences,
  windowFocused: true,
  viewedSessionId: null,
  ...patch,
});

const withEvent = (event: AgentEvent, patch: Partial<NotificationPreferences["events"][AgentEvent]>) => ({
  ...defaultNotificationPreferences,
  events: {
    ...defaultNotificationPreferences.events,
    [event]: { ...defaultNotificationPreferences.events[event], ...patch },
  },
});

it("shows a banner and plays the event's sound while the window is focused", () => {
  const plan = planFor([subject("fix-ci", "needs-you")], context());
  expect(plan.toasts).toEqual([
    {
      id: "needs-you-ses_fix-ci",
      event: "needs-you",
      title: "fix-ci needs you",
      body: "claude · fix-ci",
      sessionId: SessionId.parse("ses_fix-ci"),
    },
  ]);
  expect(plan.sound).toBe("chime");
  expect(plan.system).toBeNull();
});

it("sends a desktop notification only while the window is in the background", () => {
  const plan = planFor([subject("fix-ci", "finished")], context({ windowFocused: false }));
  expect(plan.system).toEqual({
    title: "fix-ci finished",
    body: "claude · fix-ci",
    sessionId: SessionId.parse("ses_fix-ci"),
  });
});

it("stays out of the way for the session the person is looking at", () => {
  const viewed = SessionId.parse("ses_fix-ci");
  const finished = planFor([subject("fix-ci", "finished")], context({ viewedSessionId: viewed }));
  expect(finished).toEqual({ toasts: [], sound: null, system: null });
  const asking = planFor([subject("fix-ci", "needs-you")], context({ viewedSessionId: viewed }));
  expect(asking.toasts).toEqual([]);
  expect(asking.sound).toBe("chime");
  const away = planFor([subject("fix-ci", "finished")], context({ viewedSessionId: viewed, windowFocused: false }));
  expect(away.toasts).toHaveLength(1);
});

it("collapses a burst into one banner per event and plays one sound by priority", () => {
  const plan = planFor(
    [subject("a", "finished"), subject("b", "finished"), subject("c", "finished"), subject("d", "failed")],
    context({ windowFocused: false }),
  );
  expect(plan.toasts.map((item) => item.title)).toEqual(["d failed", "3 agents finished"]);
  expect(plan.toasts[1]?.body).toBe("a, b, c");
  expect(plan.sound).toBe("low");
  expect(plan.system?.title).toBe("4 agents updated");
});

it("follows each event's switches and do not disturb", () => {
  const off = planFor([subject("a", "failed")], context({ preferences: withEvent("failed", { enabled: false }) }));
  expect(off).toEqual({ toasts: [], sound: null, system: null });
  const silent = planFor(
    [subject("a", "finished")],
    context({ preferences: withEvent("finished", { sound: "none" }) }),
  );
  expect(silent.sound).toBeNull();
  expect(silent.toasts).toHaveLength(1);
  const quiet = planFor(
    [subject("a", "needs-you")],
    context({ windowFocused: false, preferences: { ...defaultNotificationPreferences, doNotDisturb: true } }),
  );
  expect(quiet.sound).toBeNull();
  expect(quiet.system).toBeNull();
  expect(quiet.toasts).toHaveLength(1);
});

it("falls back to defaults for stored preferences that do not match the contract", () => {
  expect(parseNotificationPreferences(null)).toEqual(defaultNotificationPreferences);
  expect(parseNotificationPreferences({ ...defaultNotificationPreferences, volume: 3 })).toEqual(
    defaultNotificationPreferences,
  );
  expect(parseNotificationPreferences({ ...defaultNotificationPreferences, extra: true })).toEqual(
    defaultNotificationPreferences,
  );
  const custom = withEvent("finished", { sound: "pop", system: false });
  expect(parseNotificationPreferences(JSON.parse(JSON.stringify(custom)))).toEqual(custom);
});
