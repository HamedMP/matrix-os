import type { SessionId } from "@mos/contracts";
import { toast, type ToastAction, type ToastTone } from "@mos/ui/lib/toast";

export type NotifyInput = {
  readonly title: string;
  readonly body?: string;
  readonly tone?: ToastTone;
  readonly action?: ToastAction;
  readonly durationMs?: number;
};

export const notify = (input: NotifyInput) => toast(input);

let viewedSessionId: SessionId | null = null;

export const setViewedSession = (sessionId: SessionId | null) => {
  viewedSessionId = sessionId;
};

export const currentViewedSession = () => viewedSessionId;
