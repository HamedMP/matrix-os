import type { AgentEvent, SessionId } from "@mos/contracts";
import { toast, type ToastTone } from "@mos/ui/lib/toast";

import type { Plan } from "./plan";
import { currentNotificationPreferences } from "./preferences";
import { playSound } from "./sounds";
import { showSystemNotification } from "./system";

const tones: Readonly<Record<AgentEvent, ToastTone>> = {
  "needs-you": "needs-you",
  finished: "done",
  failed: "failed",
};

const actionLabels: Readonly<Record<AgentEvent, string>> = {
  "needs-you": "Review",
  finished: "Open",
  failed: "Open",
};

const durations: Readonly<Record<AgentEvent, number>> = {
  "needs-you": 8000,
  finished: 5000,
  failed: 8000,
};

export type Jump = (sessionId: SessionId) => void;

export const deliver = (plan: Plan, jump: Jump | null) => {
  for (const item of plan.toasts) {
    const { sessionId } = item;
    toast({
      id: item.id,
      title: item.title,
      body: item.body,
      tone: tones[item.event],
      durationMs: durations[item.event],
      ...(jump && sessionId ? { action: { label: actionLabels[item.event], onSelect: () => jump(sessionId) } } : {}),
    });
  }
  if (plan.sound) playSound(plan.sound, currentNotificationPreferences().volume);
  if (plan.system) {
    const { sessionId } = plan.system;
    showSystemNotification(
      {
        title: plan.system.title.slice(0, 120),
        body: plan.system.body.slice(0, 240),
        tag: sessionId?.slice(0, 64) ?? `matrix-${Date.now()}`,
      },
      jump && sessionId ? () => jump(sessionId) : null,
    );
  }
};
