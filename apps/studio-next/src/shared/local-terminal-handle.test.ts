import { describe, expect, it, vi } from "vitest";
import { createStreamHandle } from "./local-terminal-handle";
import type { LocalTerminalStreamHandlers } from "./local-terminal-stream-bridge";

function fakeStream() {
  let handlers: LocalTerminalStreamHandlers | null = null;
  const stream = { input: vi.fn(), ack: vi.fn(), focus: vi.fn(), facts: vi.fn(), close: vi.fn() };
  return {
    open: (given: LocalTerminalStreamHandlers) => { handlers = given; return stream; },
    stream,
    emit: (bytes: number[]) => handlers!.output(Uint8Array.from(bytes)),
    end: () => handlers!.closed(),
  };
}

describe("createStreamHandle", () => {
  it("replays output that arrived before the page subscribed, then streams live", () => {
    const fake = fakeStream();
    const handle = createStreamHandle(fake.open)!;
    fake.emit([1]); fake.emit([2]);
    const seen: number[][] = [];
    handle.onData((data) => seen.push([...data]));
    fake.emit([3]);
    expect(seen).toEqual([[1], [2], [3]]);
  });

  it("passes output straight to handlers given up front", () => {
    const fake = fakeStream();
    const output = vi.fn();
    createStreamHandle(fake.open, { output, closed: vi.fn() });
    fake.emit([9]);
    expect(output).toHaveBeenCalledWith(Uint8Array.from([9]));
  });

  it("writes text as non-binary input and reports close to late subscribers", () => {
    const fake = fakeStream();
    const handle = createStreamHandle(fake.open)!;
    handle.write("ls\r");
    expect(fake.stream.input).toHaveBeenCalledWith("ls\r", false);
    fake.end();
    const closed = vi.fn();
    handle.onClosed(closed);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("bounds what it buffers", () => {
    const fake = fakeStream();
    const handle = createStreamHandle(fake.open)!;
    for (let index = 0; index < 400; index += 1) fake.emit([index % 256]);
    const seen: number[] = [];
    handle.onData(() => seen.push(1));
    expect(seen.length).toBe(256);
  });

  it("is null when the stream cannot open", () => {
    expect(createStreamHandle(() => null)).toBeNull();
  });
});
