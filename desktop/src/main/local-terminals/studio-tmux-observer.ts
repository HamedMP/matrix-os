import { execFile, spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { z } from "zod/v4";

const exec = promisify(execFile);
const MAX_BYTES = 256 * 1024;
const MAX_PANES = 512;
const TIMEOUT_MS = 3_000;
const FORMAT = "#{pid}|#{session_id}|#{window_id}|#{pane_id}|#{pane_pid}|#{session_created}";
const Pane = z.strictObject({
  serverPid: z.number().int().positive(),
  sessionId: z.string().regex(/^\$\d{1,10}$/),
  windowId: z.string().regex(/^@\d{1,10}$/),
  paneId: z.string().regex(/^%\d{1,10}$/),
  panePid: z.number().int().positive(),
  sessionCreated: z.number().int().positive(),
});
const SocketNumber = z.string().regex(/^\d{1,20}$/);
const Birth = Pane.extend({ socketDevice: SocketNumber, socketInode: SocketNumber });
type PaneIdentity = z.infer<typeof Pane>;
export type StudioTmuxPaneBirth = z.infer<typeof Birth>;

/** Main-process endpoints resolved from the selected owner inventory. */
interface TmuxEndpoint { binary: string; socketPath: string; uid: number }
interface ControlClient {
  stdout: Readable;
  stderr: Readable;
  stdin: Writable;
  once(event: "error" | "close", listener: () => void): unknown;
  kill(): unknown;
}

function parsePane(line: string): PaneIdentity | null {
  const [serverPid, sessionId, windowId, paneId, panePid, sessionCreated, extra] = line.split("|");
  if (extra !== undefined) return null;
  const pane = Pane.safeParse({
    serverPid: Number(serverPid), sessionId, windowId, paneId, panePid: Number(panePid), sessionCreated: Number(sessionCreated),
  });
  return pane.success ? pane.data : null;
}

async function socketIdentity({ binary, socketPath, uid }: TmuxEndpoint) {
  if (!isAbsolute(binary) || !isAbsolute(socketPath) || uid < 0) throw new Error("Tmux endpoint unavailable");
  const dir = await lstat(dirname(socketPath));
  const socket = await lstat(socketPath, { bigint: true });
  if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o022) !== 0 || !socket.isSocket() || socket.uid !== BigInt(uid)
    || ((dir.mode & 0o077) !== 0 && (socket.mode & 0o022n) !== 0n)) throw new Error("Tmux endpoint unavailable");
  return { socketDevice: socket.dev.toString(), socketInode: socket.ino.toString() };
}

function sameSocket(a: Pick<StudioTmuxPaneBirth, "socketDevice" | "socketInode">, b: typeof a): boolean {
  return a.socketDevice === b.socketDevice && a.socketInode === b.socketInode;
}

async function listPanes(endpoint: TmuxEndpoint): Promise<string> {
  const { stdout } = await exec(endpoint.binary, ["-N", "-S", endpoint.socketPath, "list-panes", "-a", "-F", FORMAT],
    { timeout: TIMEOUT_MS, maxBuffer: MAX_BYTES, encoding: "utf8" });
  return stdout;
}

export async function readStudioTmuxPanes(endpoint: TmuxEndpoint, read = listPanes): Promise<StudioTmuxPaneBirth[]> {
  const socket = await socketIdentity(endpoint);
  const inventory = await read(endpoint);
  if (!sameSocket(socket, await socketIdentity(endpoint))) throw new Error("Tmux server changed");
  if (Buffer.byteLength(inventory) > MAX_BYTES) throw new Error("Tmux inventory too large");
  return inventory.split("\n", MAX_PANES).flatMap((line) => {
    const pane = parsePane(line);
    return pane ? [{ ...pane, ...socket }] : [];
  });
}

function startControl(endpoint: TmuxEndpoint, sessionId: string): ControlClient {
  const env = { ...process.env };
  delete env.TMUX;
  delete env.TMUX_PANE;
  return spawn(endpoint.binary, ["-N", "-C", "-S", endpoint.socketPath,
    "attach-session", "-r", "-f", "ignore-size,no-output", "-t", sessionId], { env, stdio: ["pipe", "pipe", "pipe"] });
}

function decodeOutput(text: string): Buffer {
  const bytes = Buffer.from(text);
  let written = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] === 92 && bytes[index + 1]! >= 48 && bytes[index + 1]! <= 51
      && bytes[index + 2]! >= 48 && bytes[index + 2]! <= 55 && bytes[index + 3]! >= 48 && bytes[index + 3]! <= 55) {
      bytes[written++] = (bytes[index + 1]! - 48) * 64 + (bytes[index + 2]! - 48) * 8 + bytes[index + 3]! - 48;
      index += 3;
    } else {
      bytes[written++] = bytes[index]!;
    }
  }
  return bytes.subarray(0, written);
}

/** Open a fresh observer and prove the requested pane before enabling output on that same client. */
export async function openStudioTmuxObserver(
  endpoint: TmuxEndpoint, input: StudioTmuxPaneBirth,
  sink: { onData(bytes: Buffer): void; onClosed(): void },
  open = startControl,
): Promise<{ close(): void }> {
  const expected = Birth.safeParse(input);
  if (!expected.success || !sameSocket(expected.data, await socketIdentity(endpoint))) throw new Error("Tmux pane changed");
  const birth = expected.data;
  const child = open(endpoint, birth.sessionId);
  const prefix = `%output ${birth.paneId} `;
  return new Promise((resolve, reject) => {
    let phase: "attaching" | "checking" | "verified" | "enabling" | "live" | "closed" = "attaching";
    let matched: PaneIdentity | null = null;
    let buffered = "";
    const isClosed = (): boolean => phase === "closed";

    const close = (error?: Error, alreadyExited = false) => {
      const previous = phase;
      if (previous === "closed") return;
      phase = "closed";
      clearTimeout(timer);
      if (!alreadyExited) child.kill();
      if (previous === "live") sink.onClosed();
      else reject(error ?? new Error("Tmux observer unavailable"));
    };

    const timer = setTimeout(() => close(), TIMEOUT_MS);
    child.once("error", () => close());
    child.once("close", () => close(undefined, true));
    child.stderr.resume();
    child.stdin.once("error", () => close());
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (isClosed()) return;
      buffered += chunk;
      if (Buffer.byteLength(buffered) > MAX_BYTES) { close(); return; }
      let end: number;
      while (!isClosed() && (end = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        if (line.startsWith("%error ") || line.startsWith("%exit")) { close(); break; }
        if (line.startsWith("%session-changed ") && line.split(" ", 3)[1] !== birth.sessionId) {
          close(new Error("Tmux pane changed"));
          break;
        }
        if (phase === "live" && line.startsWith(prefix)) {
          try { sink.onData(decodeOutput(line.slice(prefix.length))); }
          catch (error: unknown) { close(error instanceof Error ? error : undefined); }
        } else if (line.startsWith("%end ")) {
          if (phase === "attaching") phase = "checking";
          else if (phase === "checking") {
            if (!matched || Object.entries(matched).some(([key, value]) => birth[key as keyof PaneIdentity] !== value)) {
              close(new Error("Tmux pane changed"));
              break;
            }
            phase = "verified";
            void socketIdentity(endpoint).then((socket) => {
              if (phase !== "verified") return;
              if (!sameSocket(birth, socket)) { close(new Error("Tmux pane changed")); return; }
              phase = "enabling";
              child.stdin.write("refresh-client -f !no-output\n");
            }, () => close(new Error("Tmux endpoint unavailable")));
          } else if (phase === "enabling") {
            phase = "live";
            clearTimeout(timer);
            resolve({ close: () => close() });
          }
        } else if (phase === "checking" && !line.startsWith("%")) {
          matched = parsePane(line);
        }
      }
    });
    child.stdin.write(`display-message -p -t ${birth.sessionId}:${birth.windowId}.${birth.paneId} "${FORMAT}"\n`);
  });
}
