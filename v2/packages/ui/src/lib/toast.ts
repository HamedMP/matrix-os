export type ToastTone = "needs-you" | "done" | "failed" | "update" | "info";

export type ToastAction = { readonly label: string; readonly onSelect: () => void };

export type ToastInput = {
  readonly id?: string;
  readonly title: string;
  readonly body?: string;
  readonly tone?: ToastTone;
  readonly action?: ToastAction;
  readonly durationMs?: number;
};

export type Toast = {
  readonly id: string;
  readonly title: string;
  readonly body: string | null;
  readonly tone: ToastTone;
  readonly action: ToastAction | null;
  readonly durationMs: number;
  readonly createdAt: number;
  readonly closing: boolean;
};

export const toastExitMs = 400;
const maxToasts = 12;
const defaultDurationMs = 5000;

let toasts: readonly Toast[] = [];
let counter = 0;
const listeners = new Set<() => void>();
const removals = new Map<string, ReturnType<typeof setTimeout>>();

const publish = (next: readonly Toast[]) => {
  toasts = next;
  for (const listener of listeners) listener();
};

const remove = (id: string) => {
  removals.delete(id);
  publish(toasts.filter((toast) => toast.id !== id));
};

export const dismissToast = (id: string) => {
  if (removals.has(id) || !toasts.some((toast) => toast.id === id)) return;
  publish(toasts.map((toast) => (toast.id === id ? { ...toast, closing: true } : toast)));
  removals.set(
    id,
    setTimeout(() => remove(id), toastExitMs),
  );
};

export const toast = (input: ToastInput): string => {
  counter += 1;
  const id = input.id ?? `toast-${counter}`;
  const pending = removals.get(id);
  if (pending !== undefined) clearTimeout(pending);
  removals.delete(id);
  const next: Toast = {
    id,
    title: input.title,
    body: input.body ?? null,
    tone: input.tone ?? "info",
    action: input.action ?? null,
    durationMs: input.durationMs ?? defaultDurationMs,
    createdAt: Date.now(),
    closing: false,
  };
  const kept = toasts.filter((existing) => existing.id !== id);
  const overflow = kept.filter((existing) => !existing.closing).length + 1 - maxToasts;
  const trimmed = overflow > 0 ? kept.slice(overflow) : kept;
  publish([...trimmed, next]);
  return id;
};

export const subscribeToasts = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const currentToasts = () => toasts;
