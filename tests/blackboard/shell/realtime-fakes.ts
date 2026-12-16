// Test doubles for the blackboard's realtime channel: a WebSocket the test
// drives by hand and JSON responses. The production socket code runs on top
// of FakeSocket; only the network is replaced.
import type { SocketLike } from "../../../shell/src/blackboard/compose/socket";

export class FakeSocket implements SocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  static latest(): FakeSocket {
    const socket = FakeSocket.instances.at(-1);
    if (!socket) throw new Error("No socket opened");
    return socket;
  }

  static reset(): void {
    FakeSocket.instances = [];
  }

  /** Opens the socket and sends the gateway's `ready` frame. */
  accept(): void {
    this.readyState = 1;
    this.onopen?.({});
    this.emit({ type: "ready" });
  }

  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  drop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.readyState = 3;
  }
}

export function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export const TURN_ID = "turn_01JF9M4TAAAAAAAAAAAAAAAA";
export const VIEW_ID = "view_01JF9M4TAAAAAAAAAAAAAAAAAA";
export const OTHER_VIEW_ID = "view_01JF9M4TBBBBBBBBBBBBBBBBBB";

/** A view with a heading and two figures under a stack. */
export function sampleView(id = VIEW_ID, name = "Apps") {
  return {
    id,
    kind: "app" as const,
    name,
    sources: {},
    root: {
      id: "n_root",
      type: "layout.stack",
      children: [
        { id: "n_title", type: "text", props: { text: "Today", variant: "title" } },
        { id: "n_first", type: "text", props: { text: "First" } },
        { id: "n_second", type: "text", props: { text: "Second" } },
      ],
    },
  };
}
