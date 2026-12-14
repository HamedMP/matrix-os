import { expect, it } from "vite-plus/test";

import { encodeFrame, FrameError, FrameReader, LineReader } from "./frames.ts";

it("decodes frames split across arbitrary chunk boundaries", () => {
  const wire = Buffer.concat([
    encodeFrame(0, 0, Buffer.from('{"id":2}')),
    encodeFrame(7, 0, Buffer.from("hello")),
    encodeFrame(7, 2, Buffer.alloc(0)),
  ]);
  for (let size = 1; size <= wire.byteLength; size++) {
    const reader = new FrameReader();
    const frames = [];
    for (let at = 0; at < wire.byteLength; at += size) frames.push(...reader.push(wire.subarray(at, at + size)));
    expect(frames.map((f) => [f.channel, f.kind, f.payload.toString()])).toEqual([
      [0, 0, '{"id":2}'],
      [7, 0, "hello"],
      [7, 2, ""],
    ]);
  }
});

it("rejects oversized data frames from the header alone", () => {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(3, 0);
  header.writeUInt32LE(256 * 1024 + 1, 5);
  expect(() => new FrameReader().push(header)).toThrow(FrameError);
});

it("splits the hello line from the first frame", () => {
  const reader = new LineReader();
  expect(reader.push(Buffer.from('{"id":1'))).toBeNull();
  const got = reader.push(Buffer.concat([Buffer.from("}\n"), encodeFrame(0, 0, Buffer.from("{}"))]));
  expect(got?.line).toBe('{"id":1}');
  expect(new FrameReader().push(got?.rest ?? Buffer.alloc(0))).toHaveLength(1);
});
