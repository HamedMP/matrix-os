import type { AgentEvent } from "@mos/contracts";

import { deliver } from "./deliver";
import type { Plan } from "./plan";
import { currentNotificationPreferences } from "./preferences";

const samples: Readonly<Record<AgentEvent, { readonly title: string; readonly body: string }>> = {
  "needs-you": { title: "fix-ci needs you", body: "claude wants to run bun run test" },
  finished: { title: "fix-ci finished", body: "claude · Main computer" },
  failed: { title: "fix-ci failed", body: "claude stopped with an error" },
};

export const sendTestNotification = (event: AgentEvent) => {
  const preferences = currentNotificationPreferences();
  const choice = preferences.events[event];
  const sample = samples[event];
  const plan: Plan = {
    toasts: [{ id: `test-${event}`, event, title: sample.title, body: sample.body, sessionId: null }],
    sound: preferences.doNotDisturb ? null : choice.sound,
    system: preferences.doNotDisturb || !choice.system ? null : { ...sample, sessionId: null },
  };
  deliver(plan, null);
};
