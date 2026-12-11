import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { expect, it, vi } from "vitest";
import { openStudioTmuxObserver, readStudioTmuxPanes } from "@desktop/main/local-terminals/studio-tmux-observer";

const original = "103|$1|@2|%3|104|1797000000";
const ready = (line: string) => `%begin 1 4 0\n%end 1 4 0\n%session-changed $1 work\n%begin 1 5 1\n${line}\n%end 1 5 1\n`;

function controller(observed: string) {
  const stdout = new PassThrough();
  const commands: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr: new PassThrough(),
    stdin: new Writable({
      write(bytes, _, done) {
        commands.push(String(bytes));
        if (commands.length === 1) queueMicrotask(() => stdout.write(ready(observed)));
        else queueMicrotask(() => stdout.write("%begin 1 6 1\n%end 1 6 1\n"));
        done();
      },
    }),
    kill: vi.fn(),
  });
  return { child, stdout, commands };
}

async function fixture(work: (endpoint: { uid: number; socketPath: string; binary: string }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "mx-tmux-"));
  const server = createServer();
  const socketPath = join(root, "s");
  await new Promise<void>((ready, reject) => { server.once("error", reject); server.listen(socketPath, ready); });
  try { await work({ uid: process.getuid?.() ?? -1, socketPath, binary: "/usr/bin/tmux" }); }
  finally {
    await new Promise<void>((ready) => server.close(() => ready()));
    await rm(root, { force: true, recursive: true });
  }
}

it("releases output only from the verified original pane on the attached control client", async () => {
  await fixture(async (endpoint) => {
    const [birth] = await readStudioTmuxPanes(endpoint, async () => `${original}\n`);
    const { child, stdout, commands } = controller(original);
    const open = vi.fn(() => child);
    const onData = vi.fn();
    const onClosed = vi.fn();
    const viewer = await openStudioTmuxObserver(endpoint, birth!, { onData, onClosed }, open);
    expect(open.mock.calls).toHaveLength(1);
    expect(commands[0]).toContain("display-message -p -t $1:@2.%3");
    expect(commands[1]).toBe("refresh-client -f !no-output\n");
    stdout.write("%output %4 unrelated\n%output %3 fresh\\015");
    stdout.write("\n");
    expect(onData.mock.calls.map(([bytes]) => Buffer.from(bytes).toString())).toEqual(["fresh\r"]);
    child.emit("close");
    expect(onClosed).toHaveBeenCalledTimes(1);
    viewer.close();
  });
});

it("fails closed when the same pane address now reports a different process", async () => {
  await fixture(async (endpoint) => {
    const [birth] = await readStudioTmuxPanes(endpoint, async () => `${original}\n`);
    const { child, stdout, commands } = controller("103|$1|@2|%3|999|1797000000");
    const onData = vi.fn();
    await expect(openStudioTmuxObserver(endpoint, birth!, { onData, onClosed: vi.fn() }, () => child))
      .rejects.toThrow("Tmux pane changed");
    stdout.write("%output %3 replacement output\n");
    expect(commands).toHaveLength(1);
    expect(onData).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledTimes(1);
  });
});

it("does not start an observer on a different server socket", async () => {
  await fixture(async (endpoint) => {
    const [birth] = await readStudioTmuxPanes(endpoint, async () => `${original}\n`);
    const { child } = controller(original);
    const open = vi.fn(() => child);
    await expect(openStudioTmuxObserver(endpoint, { ...birth!, socketInode: "0" }, { onData: vi.fn(), onClosed: vi.fn() }, open))
      .rejects.toThrow("Tmux pane changed");
    expect(open).not.toHaveBeenCalled();
  });
});
