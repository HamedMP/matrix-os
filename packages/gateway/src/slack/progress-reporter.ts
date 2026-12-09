import { SLACK_CHECKLIST_MAX_EDITS, SLACK_CHECKLIST_MAX_ITEMS, SLACK_CHECKLIST_MIN_EDIT_MS } from "@matrix-os/contracts";
import type { SlackHomeEnvelope } from "./schemas.js";

export interface SlackChecklistItem { label: string; done: boolean }
/** "throttled" means the platform dropped this edit (its 1.5 s window): the reporter retries the latest state. */
export type SlackProgressSend = (envelope: SlackHomeEnvelope, items: SlackChecklistItem[]) => Promise<"posted" | "updated" | "throttled" | "capped" | void>;

interface Pending { envelope: SlackHomeEnvelope; items: SlackChecklistItem[]; timer: ReturnType<typeof setTimeout> }
const MAX_TRACKED = 256;

/**
 * Spec 2795 R-S4 (owner side): at most one checklist edit per 1.5 s per request (the latest state wins),
 * at most 40 edits and 12 items of 120 characters. The platform enforces the same limits in its write.
 */
export class SlackProgressReporter {
  private readonly last = new Map<string, { at: number; sent: number; digest: string }>();
  private readonly pending = new Map<string, Pending>();
  private closed = false;
  constructor(private readonly send: SlackProgressSend, private readonly now: () => number = Date.now) {}

  report(envelope: SlackHomeEnvelope, raw: SlackChecklistItem[]): void {
    if (this.closed) return;
    const items = raw.slice(0, SLACK_CHECKLIST_MAX_ITEMS).map((item) => ({ label: item.label.slice(0, 120), done: item.done }));
    const key = `${envelope.event.appId}:${envelope.event.teamId}:${envelope.event.eventId}`;
    const previous = this.last.get(key);
    const digest = JSON.stringify(items);
    if (previous?.digest === digest || (previous && previous.sent >= SLACK_CHECKLIST_MAX_EDITS + 1)) return;
    const wait = previous ? Math.max(0, previous.at + SLACK_CHECKLIST_MIN_EDIT_MS - this.now()) : 0;
    const queued = this.pending.get(key);
    if (queued) { queued.items = items; queued.envelope = envelope; return; }
    if (wait === 0) { this.flush(key, envelope, items); return; }
    const timer = setTimeout(() => {
      const next = this.pending.get(key);
      this.pending.delete(key);
      if (next && !this.closed) this.flush(key, next.envelope, next.items);
    }, wait);
    timer.unref?.();
    this.pending.set(key, { envelope, items, timer });
  }

  private flush(key: string, envelope: SlackHomeEnvelope, items: SlackChecklistItem[]): void {
    const previous = this.last.get(key);
    this.last.delete(key);
    while (this.last.size >= MAX_TRACKED) { const oldest = this.last.keys().next().value; if (oldest === undefined) break; this.last.delete(oldest); }
    this.last.set(key, { at: this.now(), sent: (previous?.sent ?? 0) + 1, digest: JSON.stringify(items) });
    void this.send(envelope, items).then((status) => {
      if (status !== "throttled" || this.closed) return;
      // Clock skew between machines: forget this digest and resend the latest state after the window.
      const current = this.last.get(key);
      if (current) this.last.set(key, { ...current, digest: "" });
      this.report(envelope, this.pending.get(key)?.items ?? items);
    }, (error: unknown) => {
      // Progress is a courtesy: a lost edit never fails the request itself.
      console.warn("[slack-progress] update unavailable", error instanceof Error ? error.name : "UnknownError");
    });
  }

  close(): void {
    this.closed = true;
    for (const pending of this.pending.values()) clearTimeout(pending.timer);
    this.pending.clear();
    this.last.clear();
  }
}
