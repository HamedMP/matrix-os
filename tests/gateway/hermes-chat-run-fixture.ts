import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { boundedOperation } from "../../packages/gateway/src/bounded-operation.js";
import type { CanonicalProviderRunEvent } from "../../packages/gateway/src/chat/provider-adapter.js";

interface HermesChatRunFixture {
  finished: Promise<CanonicalProviderRunEvent[]>;
  waitFor(assertion: () => void): Promise<void>;
}

/** Resolve the adapter's Hermes paths inside an empty home owned by this test. */
export async function withHermesChatRun<T>(
  launch: (homePath: string, signal: AbortSignal) => AsyncIterable<CanonicalProviderRunEvent>,
  exercise: (run: HermesChatRunFixture) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "matrix-hermes-chat-"));
  try {
    const homePath = await realpath(directory);
    const controller = new AbortController();
    const finished = (async () => {
      const events: CanonicalProviderRunEvent[] = [];
      for await (const event of launch(homePath, controller.signal)) events.push(event);
      return events;
    })();
    const drained = Promise.allSettled([finished]);
    try {
      return await exercise({
        finished,
        // A failed launch should fail the assertion immediately, before the RPC wait times out.
        waitFor: (assertion) => Promise.race([vi.waitFor(assertion), finished.then(assertion)]),
      });
    } finally {
      controller.abort();
      await boundedOperation(() => drained, 2_000);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
