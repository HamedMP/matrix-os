import {
  MAX_APP_OS_SNAPSHOT_CHUNK_BYTES,
  MAX_APP_OS_STREAM_BUFFER_BYTES,
  type AppOsServerFrame,
} from "@matrix-os/contracts/app-os";
import { splitSnapshot } from "./snapshot-chunks.js";

/**
 * Bytes handed to the WebSocket and not yet written out. Everything else waits
 * here, per stream, where it can still be dropped or overtaken by a sibling.
 */
const SOCKET_WINDOW_BYTES = 256 * 1024;
/** Replies a peer can leave unread before its socket is treated as dead. */
const MAX_CONTROL_BYTES = 256 * 1024;

/** One WebSocket. `done` runs when the frame has been written out, or failed. */
export interface AppOsPeer {
  send(text: string, done: (error?: Error) => void): void;
}

interface Item {
  text(): string;
  /** Runs when the frame is handed to the WebSocket. It can no longer be dropped. */
  sent?(): void;
  /** Runs once the frame has been written out. */
  written?(): void;
}

/** The outbound queue of one stream. */
export interface AppOsLane {
  /** Queue one event. False when it does not fit in the stream's buffer. */
  event(event: unknown, snapshot: boolean): boolean;
  /** Bytes of this stream still waiting, its snapshot in flight included. */
  backlog(): number;
  frame(frame: AppOsServerFrame): void;
  /** Send what is queued, then `last`. Until `sent`, `discard` can still drop all of it. */
  finish(last: AppOsServerFrame, sent: () => void, written: () => void): void;
  /** Drop what is queued and send `last`, if any. */
  discard(last?: AppOsServerFrame, sent?: () => void): void;
}

/**
 * Shares one WebSocket between its streams. Streams take turns frame by frame,
 * so one stream's backlog neither blocks its siblings nor counts against them:
 * a stream is charged for its own bytes from the moment they are queued until
 * the WebSocket reports that exact frame written.
 */
export function createAppOsOutbox(peer: AppOsPeer, onDead: () => void) {
  const control: Item[] = [];
  let controlBytes = 0;
  /** In turn order. Bounded by the stream limits; a lane leaves when it is done. */
  const lanes: Item[][] = [];
  let inFlight = 0;
  let pumping = false;
  let dead = false;
  let idle: (() => void) | null = null;

  function settleIdle(): void {
    if (!idle || (!dead && (inFlight > 0 || control.length > 0 || lanes.some(items => items.length > 0)))) return;
    const done = idle;
    idle = null;
    done();
  }

  function die(error?: unknown): void {
    if (dead) return;
    dead = true;
    control.length = 0;
    lanes.length = 0;
    if (error !== undefined) console.warn("[app-os] socket send failed", error instanceof Error ? error.name : "unknown_error");
    onDead();
  }

  function next(): Item | undefined {
    const reply = control.shift();
    if (reply) return reply;
    for (let turn = 0; turn < lanes.length; turn++) {
      const lane = lanes.shift()!;
      lanes.push(lane);
      const item = lane.shift();
      if (item) return item;
    }
    return undefined;
  }

  function pump(): void {
    if (pumping) return;
    pumping = true;
    try {
      while (!dead && inFlight < SOCKET_WINDOW_BYTES) {
        const item = next();
        if (!item) break;
        const text = item.text();
        const bytes = Buffer.byteLength(text);
        inFlight += bytes;
        item.sent?.();
        peer.send(text, (error) => {
          inFlight -= bytes;
          if (error) { die(error); return; }
          item.written?.();
          pump();
          settleIdle();
        });
      }
    } catch (error: unknown) {
      die(error);
    } finally { pumping = false; }
  }

  function reply(frame: AppOsServerFrame, sent?: () => void): void {
    if (dead) return;
    const text = JSON.stringify(frame);
    const bytes = Buffer.byteLength(text);
    if (controlBytes + bytes > MAX_CONTROL_BYTES) { die(); return; }
    controlBytes += bytes;
    control.push({ text: () => text, ...(sent ? { sent } : {}), written: () => { controlBytes -= bytes; } });
    pump();
  }

  function lane(id: string): AppOsLane {
    const items: Item[] = [];
    let buffered = 0;
    let snapshotBytes = 0;
    let chunkSeq = 0;
    lanes.push(items);
    const leave = () => {
      const index = lanes.indexOf(items);
      if (index >= 0) lanes.splice(index, 1);
    };
    return {
      event(event, snapshot) {
        if (dead) return true;
        const json = JSON.stringify(event);
        const bytes = Buffer.byteLength(json);
        // One snapshot at a time is free. What queues behind it, another snapshot included, is not.
        const free = snapshot && snapshotBytes === 0;
        if (!free && buffered + bytes > MAX_APP_OS_STREAM_BUFFER_BYTES) return false;
        const charge = (amount: number) => { if (free) snapshotBytes += amount; else buffered += amount; };
        if (bytes <= MAX_APP_OS_SNAPSHOT_CHUNK_BYTES) {
          items.push({ text: () => `{"type":"event","id":${JSON.stringify(id)},"event":${json}}`, written: () => charge(-bytes) });
        } else {
          let chunks: ReturnType<typeof splitSnapshot>;
          try { chunks = splitSnapshot({ id, seq: chunkSeq++, json }); }
          catch (error: unknown) {
            if (error instanceof RangeError) return false;
            throw error;
          }
          for (const chunk of chunks) {
            items.push({ text: () => JSON.stringify(chunk), written: () => charge(-Buffer.byteLength(chunk.data)) });
          }
        }
        charge(bytes);
        pump();
        return true;
      },
      backlog: () => buffered + snapshotBytes,
      frame(frame) {
        if (dead) return;
        items.push({ text: () => JSON.stringify(frame) });
        pump();
      },
      finish(last, sent, written) {
        if (dead) { sent(); written(); return; }
        items.push({ text: () => JSON.stringify(last), sent, written: () => { leave(); written(); } });
        pump();
      },
      discard(last, sent) {
        items.length = 0;
        leave();
        if (last) reply(last, sent);
      },
    };
  }

  return {
    reply, lane,
    /** Calls `done` once everything queued has been written out, or never can be. */
    whenIdle(done: () => void) { idle = done; settleIdle(); },
    close() {
      dead = true;
      control.length = 0;
      lanes.length = 0;
      settleIdle();
    },
  };
}
export type AppOsOutbox = ReturnType<typeof createAppOsOutbox>;
