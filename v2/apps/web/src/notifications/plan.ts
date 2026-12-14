import type { AgentEvent, NotificationPreferences, NotificationSound, SessionId } from "@mos/contracts";

export type Subject = {
  readonly sessionId: SessionId;
  readonly event: AgentEvent;
  readonly name: string;
  readonly detail: string;
};

export type ToastPlan = {
  readonly id: string;
  readonly event: AgentEvent;
  readonly title: string;
  readonly body: string;
  readonly sessionId: SessionId | null;
};

export type SystemPlan = { readonly title: string; readonly body: string; readonly sessionId: SessionId | null };

export type Plan = {
  readonly toasts: readonly ToastPlan[];
  readonly sound: NotificationSound | null;
  readonly system: SystemPlan | null;
};

export type PlanContext = {
  readonly preferences: NotificationPreferences;
  readonly windowFocused: boolean;
  readonly viewedSessionId: SessionId | null;
};

const verbs: Readonly<Record<AgentEvent, string>> = {
  "needs-you": "needs you",
  finished: "finished",
  failed: "failed",
};

const summaries: Readonly<Record<AgentEvent, string>> = {
  "needs-you": "agents need you",
  finished: "agents finished",
  failed: "agents failed",
};

const priority: readonly AgentEvent[] = ["needs-you", "failed", "finished"];

export const burstSize = 3;

const listNames = (subjects: readonly Subject[]) => {
  const names = subjects.slice(0, 3).map((subject) => subject.name);
  const rest = subjects.length - names.length;
  return rest > 0 ? `${names.join(", ")} and ${rest} more` : names.join(", ");
};

const toastsFor = (event: AgentEvent, subjects: readonly Subject[]): readonly ToastPlan[] => {
  if (subjects.length < burstSize) {
    return subjects.map((subject) => ({
      id: `${event}-${subject.sessionId}`,
      event,
      title: `${subject.name} ${verbs[event]}`,
      body: subject.detail,
      sessionId: subject.sessionId,
    }));
  }
  return [
    {
      id: `${event}-burst`,
      event,
      title: `${subjects.length} ${summaries[event]}`,
      body: listNames(subjects),
      sessionId: null,
    },
  ];
};

const systemFor = (subjects: readonly Subject[]): SystemPlan | null => {
  const [first] = subjects;
  if (first === undefined) return null;
  if (subjects.length === 1) {
    return { title: `${first.name} ${verbs[first.event]}`, body: first.detail, sessionId: first.sessionId };
  }
  const lead = priority.find((event) => subjects.some((subject) => subject.event === event)) ?? first.event;
  const count = subjects.filter((subject) => subject.event === lead).length;
  const title = count === subjects.length ? `${count} ${summaries[lead]}` : `${subjects.length} agents updated`;
  return { title, body: listNames(subjects), sessionId: null };
};

export const planFor = (subjects: readonly Subject[], context: PlanContext): Plan => {
  const { preferences, windowFocused, viewedSessionId } = context;
  const quiet = preferences.doNotDisturb;
  const enabled = subjects.filter((subject) => preferences.events[subject.event].enabled);
  const lookingAt = (subject: Subject) => windowFocused && subject.sessionId === viewedSessionId;

  const toasts = priority.flatMap((event) =>
    toastsFor(
      event,
      enabled.filter((subject) => subject.event === event && preferences.events[event].toast && !lookingAt(subject)),
    ),
  );

  const audible = quiet
    ? []
    : enabled.filter(
        (subject) =>
          preferences.events[subject.event].sound !== "none" && (subject.event === "needs-you" || !lookingAt(subject)),
      );
  const soundEvent = priority.find((event) => audible.some((subject) => subject.event === event));

  const system =
    quiet || windowFocused ? null : systemFor(enabled.filter((subject) => preferences.events[subject.event].system));

  return { toasts, sound: soundEvent === undefined ? null : preferences.events[soundEvent].sound, system };
};
