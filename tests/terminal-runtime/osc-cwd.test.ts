import { describe, expect, it } from "vitest";
import { createOscCwdReader } from "../../packages/terminal-runtime/src/osc-cwd.js";

describe("terminal OSC 7 reader", () => {
  it("reads a chunked, escaped folder report and rejects a different host", () => {
    const paths: string[] = [];
    const read = createOscCwdReader("matrix-host", (path) => paths.push(path));
    read(Buffer.from("prompt\x1b]"));
    read(Buffer.from("7;file://matrix-host/home/u/two%20%20spaces\x1b"));
    read(Buffer.from("\\after"));
    read(Buffer.from("\x1b]7;file://another-host/home/u/inferred\x07"));
    read(Buffer.from("\x1b]7;file:///home/u/next\x07"));
    expect(paths).toEqual(["/home/u/two  spaces", "/home/u/next"]);
  });

  it("bounds unfinished data, drops malformed escapes, and resumes at the next report", () => {
    const paths: string[] = [];
    const read = createOscCwdReader("matrix-host", (path) => paths.push(path));
    read(Buffer.from("\x1b]7;file:///home/u/" + "x".repeat(9000)));
    read(Buffer.from("\x07\x1b]7;file:///home/u/%2fescape\x07"));
    read(Buffer.from("\x1b]7;file://localhost/home/u/next\x07"));
    expect(paths).toEqual(["/home/u/next"]);
  });
});
