import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLE_DIR, makeStateDir, removeDir } from "./helpers.js";

const SCRIPT = join(BUNDLE_DIR, "lib/retention-sweep.py");
const DAY = 86_400_000;
const ADMIN = "admin-tok-0123456789";
const AS_TOKENS = { whatsapp: "wa-as-tok-0123456789", doublepuppet: "dp-as-tok-0123456789" };
const BOT = "@whatsappbot:bridge.test";
const OWNER = "@mxo_abc123:bridge.test";
const PLAINTEXT = "PLAINTEXT-must-not-survive";
const MARKER = "com.matrix-os.retention.marker";

interface Ev { event_id: string; type: string; ts: number; sender: string; state_key?: string; body?: string }
interface Room { events: Ev[]; members: string[] }
interface Call { method: string; path: string; auth?: string; body: Record<string, unknown> }

let seq = 0;
const ev = (type: string, ageMs: number, extra: Partial<Ev> = {}): Ev =>
  ({ event_id: `$e${++seq}`, type, ts: Date.now() - ageMs, sender: BOT, ...extra });
const state = (ageMs: number) => ev("m.room.member", ageMs, { state_key: OWNER });
const message = (ageMs: number) => ev("m.room.message", ageMs, { sender: "@whatsapp_123:bridge.test", body: PLAINTEXT });

/** Admin, timestamp, context, send and purge APIs with Synapse's purge semantics (v1.165). */
function fakeSynapse(rooms: Map<string, Room>, calls: Call[], failPurge = false): Promise<Server> {
  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const read = (req: IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => resolve(raw ? JSON.parse(raw) : {}));
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const body = await read(req);
    calls.push({ method: req.method ?? "", path: url.pathname, auth: req.headers.authorization, body });
    const parts = url.pathname.split("/").map(decodeURIComponent);
    const room = rooms.get(parts[5] ?? "");
    if (url.pathname.startsWith("/_synapse/admin/") && req.headers.authorization !== `Bearer ${ADMIN}`) return reply(res, 403, { errcode: "M_FORBIDDEN" });
    if (url.pathname === "/_synapse/admin/v1/rooms") return reply(res, 200, { rooms: [...rooms.keys()].map((room_id) => ({ room_id })), total_rooms: rooms.size });
    if (room && parts[6] === "timestamp_to_event") {
      const ts = Number(url.searchParams.get("ts"));
      const found = url.searchParams.get("dir") === "b" ? room.events.findLast((e) => e.ts <= ts) : room.events.find((e) => e.ts >= ts);
      return found ? reply(res, 200, { event_id: found.event_id, origin_server_ts: found.ts }) : reply(res, 404, { errcode: "M_NOT_FOUND" });
    }
    if (room && parts[6] === "context") {
      const found = room.events.find((e) => e.event_id === parts[7]);
      if (!found) return reply(res, 404, { errcode: "M_NOT_FOUND" });
      const { body: text, ts, ...rest } = found;
      return reply(res, 200, { event: { ...rest, origin_server_ts: ts, content: text ? { msgtype: "m.text", body: text } : {} } });
    }
    if (room && parts[6] === "members") return reply(res, 200, { members: room.members, total: room.members.length });
    if (room && parts[4] === "purge_history") {
      if (failPurge) return reply(res, 500, { errcode: "M_UNKNOWN", error: `internal ${PLAINTEXT}` });
      const cut = room.events.findIndex((e) => e.event_id === body.purge_up_to_event_id);
      if (cut < 0) return reply(res, 404, { errcode: "M_NOT_FOUND" });
      // Synapse keeps state events and, without delete_local_events, every local event.
      if (body.delete_local_events === true) room.events = room.events.filter((e, i) => i >= cut || e.state_key !== undefined);
      return reply(res, 200, { purge_id: "p1" });
    }
    if (url.pathname === "/_synapse/admin/v1/purge_history_status/p1") return reply(res, 200, { status: "complete" });
    const sendRoom = url.pathname.startsWith("/_matrix/client/v3/rooms/") ? rooms.get(parts[5] ?? "") : undefined;
    if (req.method === "PUT" && sendRoom && parts[6] === "send") {
      const user = url.searchParams.get("user_id") ?? "";
      const token = user === BOT ? AS_TOKENS.whatsapp : user === OWNER ? AS_TOKENS.doublepuppet : "";
      if (!token || req.headers.authorization !== `Bearer ${token}` || !sendRoom.members.includes(user)) return reply(res, 403, { errcode: "M_FORBIDDEN" });
      const marker = ev(parts[7] ?? "", 0, { sender: user });
      sendRoom.events.push(marker);
      return reply(res, 200, { event_id: marker.event_id });
    }
    return reply(res, 404, { errcode: "M_UNRECOGNIZED" });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

describe("lib/retention-sweep.py", () => {
  let dir: string;
  let server: Server | undefined;
  beforeEach(() => {
    dir = makeStateDir();
    mkdirSync(join(dir, "appservices"));
    writeFileSync(join(dir, "admin-token"), `${ADMIN}\n`);
    for (const [id, token] of Object.entries(AS_TOKENS)) {
      writeFileSync(join(dir, "appservices", `${id}.yaml`), `id: ${id}\nas_token: "${token}"\nhs_token: "x"\n`);
    }
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
    removeDir(dir);
  });

  function sweep(port: number): Promise<{ code: number | null; out: string }> {
    return new Promise((resolve) => {
      const child = spawn("python3", ["-I", SCRIPT], {
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          MBH_SYNAPSE_URL: `http://127.0.0.1:${port}`,
          MBH_SWEEP_ONCE: "1",
          MBH_ADMIN_TOKEN_FILE: join(dir, "admin-token"),
          MBH_APPSERVICE_DIR: join(dir, "appservices"),
          MBH_SWEEP_HEARTBEAT: join(dir, "heartbeat"),
        },
      });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      child.on("close", (code) => resolve({ code, out }));
    });
  }

  const bodies = (rooms: Map<string, Room>) => [...rooms.values()].flatMap((room) => room.events.filter((e) => e.body).map((e) => e.event_id));

  it("purges an idle portal's expired last message and any expired message before a long gap", async () => {
    const rooms = new Map<string, Room>([
      ["!idle:bridge.test", { members: [OWNER, BOT], events: [state(10 * DAY), message(8 * DAY)] }],
      ["!botless:bridge.test", { members: [OWNER], events: [state(10 * DAY), message(9 * DAY)] }],
      ["!gap:bridge.test", { members: [OWNER, BOT], events: [state(10 * DAY), message(9 * DAY), message(DAY)] }],
      ["!fresh:bridge.test", { members: [OWNER, BOT], events: [state(10 * DAY), message(DAY)] }],
    ]);
    const recent = rooms.get("!gap:bridge.test")!.events[2]!.event_id;
    const calls: Call[] = [];
    server = await fakeSynapse(rooms, calls);
    const run = await sweep((server.address() as AddressInfo).port);

    expect(run.code, run.out).toBe(0);
    expect(bodies(rooms).sort()).toEqual([recent, rooms.get("!fresh:bridge.test")!.events[1]!.event_id].sort());
    const markers = [...rooms.values()].flatMap((room) => room.events.filter((e) => e.type === MARKER));
    expect(markers.map((e) => e.sender).sort()).toEqual([BOT, OWNER].sort());
    expect(rooms.get("!gap:bridge.test")!.events.some((e) => e.type === MARKER)).toBe(false);
    expect(calls.filter((c) => c.path.includes("/purge_history/")).every((c) => c.body.delete_local_events === true)).toBe(true);
    expect(existsSync(join(dir, "heartbeat"))).toBe(true);
    for (const secret of [PLAINTEXT, ADMIN, ...Object.values(AS_TOKENS)]) expect(run.out).not.toContain(secret);

    // A second sweep finds only state events and markers behind the cutoff: no new writes.
    calls.length = 0;
    expect((await sweep((server.address() as AddressInfo).port)).code).toBe(0);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("fails without a heartbeat and logs only the error code when a purge fails", async () => {
    const rooms = new Map<string, Room>([["!idle:bridge.test", { members: [BOT], events: [state(10 * DAY), message(8 * DAY)] }]]);
    server = await fakeSynapse(rooms, [], true);
    const run = await sweep((server.address() as AddressInfo).port);
    expect(run.code).not.toBe(0);
    expect(run.out).toContain("M_UNKNOWN");
    expect(run.out).not.toContain(PLAINTEXT);
    expect(existsSync(join(dir, "heartbeat"))).toBe(false);
  });
});
