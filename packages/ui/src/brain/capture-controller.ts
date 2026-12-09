import { BRAIN_CAPTURE_QUEUE_MAX, BRAIN_UNDO_WINDOW_MS, brainErrorCopy, type BrainCaptureTarget } from "@matrix-os/contracts/brain";
import { BrainRequestError, type BrainClient } from "./brain-client.js";
import { isRetryableCaptureError, type BrainCaptureQueue, type QueuedCaptureInput } from "./capture-queue.js";

export interface CaptureToast {
  kind: "saved" | "queued" | "full" | "error" | "undone";
  text: string;
  /** Set while Undo is offered (5 s after a save). */
  captureId?: string;
}

export interface CaptureControllerState {
  toast: CaptureToast | null;
  queued: number;
}

export interface CaptureSubmit {
  text: string;
  target: BrainCaptureTarget;
  /** The capturer's local date (YYYY-MM-DD) and time (HH:MM). */
  localDate: string;
  localTime: string;
}

export interface CaptureControllerOptions {
  client: Pick<BrainClient, "captures">;
  queue: BrainCaptureQueue;
  newId?: () => string;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Called after a capture lands, so open views can refresh. */
  onSaved?: () => void;
}

export function captureTargetLabel(target: BrainCaptureTarget): string {
  if (target.kind === "daily") return "Today";
  if (target.kind === "todo") return "Todo";
  return (target.path.split("/").pop() ?? target.path).replace(/\.md$/i, "");
}

/** Local calendar date and time for a capture, from the device clock. */
export function localStamp(date = new Date()): { localDate: string; localTime: string } {
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    localDate: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    localTime: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

/**
 * Sends captures after the overlay has already closed, queues them when Brain can't be reached,
 * and offers Undo for 5 s. Framework-free so the overlay can unmount the moment the person hits ⏎.
 */
export class BrainCaptureController {
  private state: CaptureControllerState = { toast: null, queued: 0 };
  private readonly listeners = new Set<() => void>();
  private toastTimer: unknown = null;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly newId: () => string;
  private readonly unsubscribeQueue: () => void;

  constructor(private readonly options: CaptureControllerOptions) {
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.unsubscribeQueue = options.queue.subscribe(() => this.set({ queued: options.queue.size }));
  }

  getState = (): CaptureControllerState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<CaptureControllerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private toast(toast: CaptureToast, ms = BRAIN_UNDO_WINDOW_MS): void {
    if (this.toastTimer !== null) this.clearTimer(this.toastTimer);
    this.set({ toast });
    this.toastTimer = this.setTimer(() => {
      this.toastTimer = null;
      this.set({ toast: null });
    }, ms);
  }

  dismiss(): void {
    if (this.toastTimer !== null) { this.clearTimer(this.toastTimer); this.toastTimer = null; }
    this.set({ toast: null });
  }

  /** Starts the save and returns at once; the outcome arrives as a toast. */
  submit(capture: CaptureSubmit): Promise<void> {
    const text = capture.text.trim();
    if (!text) return Promise.resolve();
    const input: QueuedCaptureInput = {
      clientCaptureId: this.newId(), text, channel: "app", target: capture.target,
      localDate: capture.localDate, localTime: capture.localTime,
    };
    const label = captureTargetLabel(capture.target);
    return this.options.client.captures.create(input).then((saved) => {
      this.toast({ kind: "saved", text: `Saved to ${label}`, captureId: saved.id });
      this.options.onSaved?.();
    }, async (error: unknown) => {
      if (!isRetryableCaptureError(error)) {
        this.toast({ kind: "error", text: brainErrorCopy(error instanceof BrainRequestError ? error.code : undefined) });
        return;
      }
      const queued = await this.options.queue.enqueue(input);
      if (queued === "full") {
        this.toast({ kind: "full", text: `Not saved: ${BRAIN_CAPTURE_QUEUE_MAX} captures are already waiting. Reconnect to send them.` }, 10_000);
      } else {
        this.toast({ kind: "queued", text: "Saved on this device · sends when Brain reconnects" });
      }
    });
  }

  async undo(): Promise<void> {
    const id = this.state.toast?.captureId;
    if (!id) return;
    this.dismiss();
    try {
      await this.options.client.captures.undo(id);
      this.toast({ kind: "undone", text: "Capture removed" }, 2_500);
      this.options.onSaved?.();
    } catch (error: unknown) {
      this.toast({ kind: "error", text: brainErrorCopy(error instanceof BrainRequestError ? error.code : undefined) });
    }
  }

  /** Sends queued captures once; call when the event stream comes back. */
  async replay(): Promise<void> {
    const result = await this.options.queue.replay((input) => this.options.client.captures.create(input));
    if (result.sent > 0) {
      this.toast({ kind: "saved", text: `Sent ${result.sent} saved ${result.sent === 1 ? "capture" : "captures"}` }, 3_000);
      this.options.onSaved?.();
    }
  }

  dispose(): void {
    if (this.toastTimer !== null) this.clearTimer(this.toastTimer);
    this.toastTimer = null;
    this.unsubscribeQueue();
    this.listeners.clear();
  }
}
