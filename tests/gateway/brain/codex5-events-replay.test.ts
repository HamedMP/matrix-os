import { expect, it, vi } from "vitest";
import { BrainEventBus } from "../../../packages/gateway/src/brain/events.js";
import { bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

it.each(["overflow", "timeout"])("requests resync on %s while replay is stalled and ignores its late rows", async (cause) => {
  const store = await createBrainDb();
  const bus = new BrainEventBus({ db: store.db, timers: false });
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const drained = Promise.withResolvers<void>();
  let subscribed: Promise<() => void> | undefined;
  const sink = { event: vi.fn(() => true), heartbeat: () => true, resyncRequired: vi.fn(), shutdown() {} };
  const append = () => bus.append(OWNER, { type: "brain.note.changed", payload: { path: "Inbox/A.md", change: "updated", etag: null } });
  try {
    await bootstrapBrainDatabase(store.db);
    await append();
    const executor = store.db.getExecutor();
    const acquire = executor.provideConnection.bind(executor);
    vi.spyOn(executor, "provideConnection").mockImplementationOnce(async consumer => {
      entered.resolve();
      await release.promise;
      try { return await acquire(consumer); }
      finally { drained.resolve(); }
    });
    if (cause === "timeout") vi.useFakeTimers();
    subscribed = bus.subscribe(OWNER, "0", sink);
    await entered.promise;
    if (cause === "overflow") {
      for (let i = 0; i < 65; i++) await append();
    } else {
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(sink.resyncRequired).toHaveBeenCalledOnce();
    const unsubscribe = await subscribed;
    release.resolve();
    await drained.promise;
    expect(sink.event).not.toHaveBeenCalled();
    const live = await append();
    expect(sink.event).toHaveBeenCalledExactlyOnceWith(live);
    expect(sink.resyncRequired).toHaveBeenCalledOnce();
    unsubscribe();
  } finally {
    vi.useRealTimers();
    release.resolve();
    (await subscribed)?.();
    bus.close();
    await store.destroy();
  }
});
