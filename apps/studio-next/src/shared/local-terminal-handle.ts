import type { LocalTerminalStreamHandle } from "./host";
import type { LocalTerminalStream, LocalTerminalStreamHandlers } from "./local-terminal-stream-bridge";

// Output that arrives before the page subscribes is kept, up to these bounds, then the oldest goes.
const MAX_BUFFERED_CHUNKS = 256;
const MAX_BUFFERED_BYTES = 1024 * 1024;

/**
 * Wraps one attachment's stream for the page: handlers given up front receive output directly;
 * otherwise `onData`/`onClosed` subscribe later and get what arrived in between.
 */
export function createStreamHandle(
  open: (handlers: LocalTerminalStreamHandlers) => LocalTerminalStream | null,
  handlers?: { output(data: Uint8Array): void; closed(): void },
): LocalTerminalStreamHandle | null {
  const dataListeners = new Set<(data: Uint8Array) => void>();
  const closedListeners = new Set<() => void>();
  let buffered: Uint8Array[] = [];
  let bufferedBytes = 0;
  let closed = false;

  const stream = open({
    output(data) {
      if (typeof handlers?.output === "function") { handlers.output(data); return; }
      if (dataListeners.size > 0) { for (const listener of dataListeners) listener(data); return; }
      buffered.push(data);
      bufferedBytes += data.byteLength;
      while (buffered.length > MAX_BUFFERED_CHUNKS || bufferedBytes > MAX_BUFFERED_BYTES) bufferedBytes -= buffered.shift()?.byteLength ?? 0;
    },
    closed() {
      closed = true;
      if (typeof handlers?.closed === "function") handlers.closed();
      for (const listener of closedListeners) listener();
    },
  });
  if (!stream) return null;

  return {
    onData(listener) {
      dataListeners.add(listener);
      const replay = buffered;
      buffered = [];
      bufferedBytes = 0;
      for (const chunk of replay) listener(chunk);
      return () => { dataListeners.delete(listener); };
    },
    onClosed(listener) {
      if (closed) { listener(); return () => undefined; }
      closedListeners.add(listener);
      return () => { closedListeners.delete(listener); };
    },
    write: (text) => stream.input(text, false),
    input: (data, binary) => stream.input(data, binary === true),
    ack: (count) => stream.ack(count),
    focus: (focused) => stream.focus(focused),
    facts: (display) => stream.facts(display),
    close() {
      buffered = [];
      dataListeners.clear();
      closedListeners.clear();
      stream.close();
    },
  };
}
