import { once } from "node:events";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import {
  APP_OS_GATEWAY_TIMEOUT_MS, APP_OS_REAUTHORIZE_MS, APP_OS_SOCKET_IDLE_MS, APP_OS_STREAMS, APP_OS_STREAMS_PER_DOCUMENT,
  MAX_APP_OS_CLIENT_FRAME_BYTES, MAX_APP_OS_STREAM_BUFFER_BYTES, appOsFailure, type AppOsFailure,
} from "@matrix-os/contracts/app-os";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { APP_OS_SOCKETS, APP_OS_SOCKETS_PER_APP } from "../../../packages/gateway/src/app-os/socket.js";
import { withMaxPayload } from "../../../packages/gateway/src/websocket-payload.js";
import { ATTACH, INSTALLATION, OWNERSHIP_KEY, appOsHarness, cleanupHarness, needsApproval, output, settle, snapshot } from "./stream-harness.js";

type Harness = Awaited<ReturnType<typeof appOsHarness>>;
const typed = (h: Harness, index = 0) => h.attachments[index]!.sent.filter((frame) => frame.type === "input").map((frame) => frame.data);
async function connectAll(h: Harness, apps: string[]) {
  const peers: Array<Awaited<ReturnType<Harness["connect"]>>> = [];
  for (const app of apps) peers.push(await h.connect(`app=${app}`));
  return peers;
}
afterEach(cleanupHarness);

describe("connecting", () => {
  it("fixes one valid app identity at connect", async () => {
    const h = await appOsHarness();
    for (const query of ["", "app=", "app=..%2Fsystem", "app=Bad%20Name", "app=one&app=two"]) {
      expect((await h.connect(query)).response.status, query).toBe(400);
    }
    const peer = await h.connect("app=games%2Fchess");
    expect(peer.frames).toEqual([{ type: "ready" }]);
    await peer.opened("t");
    expect(h.authorize.mock.calls.every(([app]) => app === "games/chess")).toBe(true);
    peer.send({ type: "open", id: "x", operation: "terminal.tab.attach", input: ATTACH, app: "other" });
    expect(peer.raw.close).toHaveBeenCalledWith(1003, expect.any(String));
  });

  it("needs exactly one valid installation at connect", async () => {
    const h = await appOsHarness();
    const one = `&installation=${INSTALLATION}`;
    for (const query of ["", "&installation=", "&installation=abc", `&installation=${INSTALLATION.toUpperCase()}`, `${one}0`, `${one}${one}`,
      `${one}&installation=${"b".repeat(64)}`]) {
      expect((await h.connect("app=my-terminal", query)).response.status, query).toBe(400);
    }
    expect((await h.connect("app=my-terminal", one)).frames).toEqual([{ type: "ready" }]);
  });

  it.each([401, 403, 500] as const)("answers %s before the upgrade when the owner check does", async (status) => {
    const h = await appOsHarness({ resolveOwner: () => ({ ok: false, status }) });
    const refused = await h.connect();
    expect(refused.response.status).toBe(status);
    expect(refused.frames).toEqual([]);
  });

  it("counts sockets of one app together, whichever name they connect by", async () => {
    const h = await appOsHarness({ resolveIdentity: async (name: string) => name === "chess" ? "games/chess" : name });
    for (let index = 0; index < APP_OS_SOCKETS_PER_APP; index++) {
      expect((await h.connect(index % 2 ? "app=chess" : "app=games%2Fchess")).frames).toEqual([{ type: "ready" }]);
    }
    for (const query of ["app=chess", "app=games%2Fchess"]) {
      expect((await h.connect(query)).response.status).toBe(429);
    }
    expect((await h.connect("app=other")).frames).toEqual([{ type: "ready" }]);
  });

  it("is unavailable when the installed apps cannot be read", async () => {
    const h = await appOsHarness({ resolveIdentity: async () => { throw new Error("EACCES /home/matrix/apps"); } });
    const { response } = await h.connect();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("/home");
  });

  it("caps sockets per app and overall, and frees the slot on close", async () => {
    const h = await appOsHarness();
    const first = await connectAll(h, Array.from({ length: APP_OS_SOCKETS_PER_APP }, () => "one"));
    expect(first.map((peer) => peer.frames)).toEqual(first.map(() => [{ type: "ready" }]));
    const refused = await h.connect("app=one");
    expect(refused.response.status).toBe(429);
    expect(refused.frames).toEqual([]);
    first[0]!.drop();
    expect((await h.connect("app=one")).frames).toEqual([{ type: "ready" }]);
    for (let index = APP_OS_SOCKETS_PER_APP; index < APP_OS_SOCKETS; index++) {
      expect((await h.connect(`app=app${index}`)).frames).toEqual([{ type: "ready" }]);
    }
    expect((await h.connect("app=last")).response.status).toBe(429);
  });

  it("keeps the windows of a replaced app out of its successor's allowance, but not out of the overall one", async () => {
    const h = await appOsHarness();
    const windows = async (installation: string, count = APP_OS_SOCKETS_PER_APP) => {
      const statuses: number[] = [];
      for (let index = 0; index < count; index++) statuses.push((await h.connect("app=one", `&installation=${installation}`)).response.status);
      return statuses;
    };
    const full = Array.from({ length: APP_OS_SOCKETS_PER_APP }, () => 200);
    expect(await windows(INSTALLATION)).toEqual(full);
    const installations = Array.from({ length: APP_OS_SOCKETS / APP_OS_SOCKETS_PER_APP - 1 }, (_, index) => String(index).repeat(64));
    for (const installation of installations) {
      expect(await windows(installation)).toEqual(full);
      expect(await windows(installation, 1)).toEqual([429]);
    }
    expect(await windows("f".repeat(64), 1)).toEqual([429]);
  });

  it("counts an upgrade before it finishes, and gives its place back when it never does", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const h = await appOsHarness();
      const upgrade = async (app: string) => (await h.app.request(`/ws/app-os?app=${app}&installation=${INSTALLATION}`)).status;
      const burst = (count: number, app: (index: number) => string) => Promise.all(Array.from({ length: count }, (_, index) => upgrade(app(index))));
      const accepted = (statuses: number[]) => statuses.filter((status) => status === 200).length;
      expect(accepted(await burst(20, () => "one"))).toBe(APP_OS_SOCKETS_PER_APP);
      expect(accepted(await burst(100, (index) => `app${index}`))).toBe(APP_OS_SOCKETS - APP_OS_SOCKETS_PER_APP);
      vi.advanceTimersByTime(10_000);
      expect(await upgrade("one")).toBe(200);
    } finally { vi.useRealTimers(); }
  });

  it("takes a place before it looks up the app, gives it back when that failed or is late, and counts a lookup until it settles", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const lookups: Array<(identity: string) => void> = [];
      const resolveIdentity = vi.fn((_app: string) => new Promise<string>((resolve) => { lookups.push(resolve); }));
      const h = await appOsHarness({ resolveIdentity });
      const answers = Array.from({ length: APP_OS_SOCKETS + 5 }, (_, index) => h.connect(`app=app${index}`).then(({ response }) => response.status));
      expect((await Promise.all(answers.slice(APP_OS_SOCKETS))).every((status) => status === 429)).toBe(true);
      expect(resolveIdentity).toHaveBeenCalledTimes(APP_OS_SOCKETS);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(new Set(await Promise.all(answers.slice(0, APP_OS_SOCKETS)))).toEqual(new Set([503]));
      expect((await h.connect()).response.status).toBe(429);
      for (const resolve of lookups) resolve("late");
      await vi.advanceTimersByTimeAsync(0);
      resolveIdentity.mockRejectedValue(new Error("unreadable"));
      for (let index = 0; index <= APP_OS_SOCKETS; index++) expect((await h.connect()).response.status).toBe(503);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["text that is not JSON", "{"], ["an unknown frame", { type: "grant" }],
    ["a duplicate stream id", { type: "open", id: "t", operation: "terminal.tab.attach", input: ATTACH }],
  ])("closes on %s and detaches its streams", async (_name, frame) => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    peer.send(frame);
    expect(peer.raw.close).toHaveBeenCalledWith(1003, expect.any(String));
    expect(h.attachments[0]!.closed).toBe(true);
  });

  it("closes on a client frame over the byte limit", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    peer.type("t", "界".repeat(Math.ceil(MAX_APP_OS_CLIENT_FRAME_BYTES / 3)));
    expect(peer.raw.close).toHaveBeenCalledWith(1009, expect.any(String));
    expect(typed(h)).toEqual([]);
  });
});

describe("opening", () => {
  it.each([
    ["undeclared", appOsFailure("undeclared", "terminal.control")], ["conflict", appOsFailure("conflict")], ["denied", appOsFailure("denied", "terminal.control")],
    ["approval_required, with what a host must ask about", needsApproval()],
  ])("answers the authorizer's refusal unchanged: %s", async (_name, failure) => {
    const h = await appOsHarness();
    h.authorize.mockResolvedValue(failure);
    const peer = await h.connect();
    peer.open("t");
    await vi.waitFor(() => expect(peer.of("t")).toEqual([{ type: "error", id: "t", error: failure.error }]));
    expect(h.authorize).toHaveBeenCalledWith("my-terminal", "terminal.tab.attach", ATTACH, INSTALLATION);
    expect(h.attachments).toEqual([]);
  });

  it("is unavailable when the authorizer throws, and refuses calls and unknown operations", async () => {
    const h = await appOsHarness();
    h.authorize.mockRejectedValue(new Error("grants at /home/matrix/system"));
    const peer = await h.connect();
    peer.open("t");
    peer.open("call", {}, "terminal.tabs.list");
    peer.open("unknown", {}, "terminal.nothing");
    await vi.waitFor(() => expect([peer.refusedWith("t"), peer.refusedWith("call"), peer.refusedWith("unknown")])
      .toEqual([["unavailable"], ["invalid_request"], ["invalid_request"]]));
    expect(JSON.stringify(peer.frames)).not.toContain("/home");
    expect(h.authorize).toHaveBeenCalledTimes(1);
  });

  it("reserves slots before authorizing, per document and overall", async () => {
    const h = await appOsHarness();
    const pending = Promise.withResolvers<never>();
    h.authorize.mockReturnValue(pending.promise);
    const peers = await connectAll(h, Array.from({ length: APP_OS_STREAMS / APP_OS_STREAMS_PER_DOCUMENT }, (_, index) => `app${index}`));
    for (let index = 0; index <= APP_OS_STREAMS_PER_DOCUMENT; index++) peers[0]!.open(`s${index}`);
    expect(peers[0]!.refusedWith(`s${APP_OS_STREAMS_PER_DOCUMENT}`)).toEqual(["busy"]);
    for (const peer of peers.slice(1)) for (let index = 0; index < APP_OS_STREAMS_PER_DOCUMENT; index++) peer.open(`s${index}`);
    const extra = await h.connect("app=extra");
    extra.open("t");
    expect(extra.refusedWith("t")).toEqual(["busy"]);
    expect(h.authorize).toHaveBeenCalledTimes(APP_OS_STREAMS);
    // A closed open still costs its slot until its check settles, so closing cannot queue unlimited checks.
    peers[0]!.send({ type: "close", id: "s0" });
    extra.open("u");
    expect(extra.refusedWith("u")).toEqual(["busy"]);
    pending.resolve(appOsFailure("denied") as never);
    await settle();
    h.authorize.mockResolvedValue({ ok: true, app: { identity: "extra" }, scope: "terminal.control" });
    await extra.opened("v");
  });

  it("leaves nothing attached when the stream or socket closes while authorizing", async () => {
    const h = await appOsHarness();
    const onRevoked = vi.fn();
    h.ownership.attach({ key: OWNERSHIP_KEY, viewerId: "person", exclusive: true, onRevoked });
    const pending = Promise.withResolvers<{ ok: true; app: { identity: string }; scope: "terminal.control" }>();
    h.authorize.mockReturnValue(pending.promise);
    const peer = await h.connect();
    const dropped = await h.connect();
    peer.open("t");
    dropped.open("t");
    peer.send({ type: "close", id: "t" });
    dropped.drop();
    pending.resolve({ ok: true, app: { identity: "my-terminal" }, scope: "terminal.control" });
    await settle();
    expect(peer.of("t")).toEqual([{ type: "closed", id: "t", reason: "closed" }]);
    expect(h.attachments).toEqual([]);
    expect(onRevoked).not.toHaveBeenCalled();
  });

  it("leaves nothing attached when the stream closes while looking up its terminal", async () => {
    const h = await appOsHarness();
    const onRevoked = vi.fn();
    h.ownership.attach({ key: OWNERSHIP_KEY, viewerId: "person", exclusive: true, onRevoked });
    const workspaces = await h.listWorkspaces();
    const pending = Promise.withResolvers<unknown>();
    h.listWorkspaces.mockClear().mockReturnValue(pending.promise);
    const peer = await h.connect();
    peer.open("t");
    await vi.waitFor(() => expect(h.listWorkspaces).toHaveBeenCalled());
    peer.send({ type: "close", id: "t" });
    pending.resolve(workspaces);
    await settle();
    expect(h.attachments).toEqual([]);
    expect(onRevoked).not.toHaveBeenCalled();
  });

  describe("while its attach waits for project admission", () => {
    async function waitingForAdmission() {
      const admission = Promise.withResolvers<void>();
      const reached = vi.fn();
      const h = await appOsHarness({}, { withWorkspace: async (_owner: string, _workspace: string, _action: string, run: () => Promise<unknown>) => {
        reached();
        await admission.promise;
        return run();
      } });
      const onRevoked = vi.fn();
      h.ownership.attach({ key: OWNERSHIP_KEY, viewerId: "person", exclusive: true, onRevoked });
      const peer = await h.connect();
      peer.open("t");
      await vi.waitFor(() => expect(reached).toHaveBeenCalled());
      return { h, peer, onRevoked, admit: () => admission.resolve() };
    }

    it("takes nothing once the grant is gone, even before the change is announced", async () => {
      const { h, peer, onRevoked, admit } = await waitingForAdmission();
      h.authorize.mockResolvedValue(needsApproval());
      admit();
      await vi.waitFor(() => expect(peer.of("t")).toEqual([{ type: "error", id: "t", error: needsApproval().error }]));
      await settle();
      expect(onRevoked).not.toHaveBeenCalled();
      expect(h.attachments).toEqual([]);
    });

    it("waits for a check that started after the latest grant change", async () => {
      const { h, peer, onRevoked, admit } = await waitingForAdmission();
      const stale = Promise.withResolvers<{ ok: true; app: { identity: string }; scope: "terminal.control" }>();
      const current = Promise.withResolvers<AppOsFailure>();
      h.authorize.mockReturnValueOnce(stale.promise).mockReturnValue(current.promise);
      admit();
      await settle();
      h.grantsChanged();
      stale.resolve({ ok: true, app: { identity: "my-terminal" }, scope: "terminal.control" });
      await settle();
      expect(onRevoked).not.toHaveBeenCalled();
      expect(h.attachments).toEqual([]);
      current.resolve(needsApproval());
      await vi.waitFor(() => expect(peer.refusedWith("t")).toEqual(["approval_required"]));
      expect(h.attachments).toEqual([]);
    });

    it("attaches when the app keeps its access through a grant change", async () => {
      const { h, peer, onRevoked, admit } = await waitingForAdmission();
      h.grantsChanged();
      admit();
      await vi.waitFor(() => expect(peer.has("opened", "t")).toBe(true));
      expect(onRevoked).toHaveBeenCalledOnce();
      peer.type("t", "ok");
      await vi.waitFor(() => expect(typed(h)).toEqual(["ok"]));
    });
  });

  it("checks again when grants change before the first check answers", async () => {
    const h = await appOsHarness();
    const stale = Promise.withResolvers<{ ok: true; app: { identity: string }; scope: "terminal.control" }>();
    const current = Promise.withResolvers<AppOsFailure>();
    h.authorize.mockReturnValueOnce(stale.promise).mockReturnValue(current.promise);
    const peer = await h.connect();
    peer.open("t");
    h.grantsChanged();
    stale.resolve({ ok: true, app: { identity: "my-terminal" }, scope: "terminal.control" });
    await settle();
    expect(h.attachments).toEqual([]);
    current.resolve(needsApproval());
    await vi.waitFor(() => expect(peer.refusedWith("t")).toEqual(["approval_required"]));
    expect(h.attachments).toEqual([]);
  });
});

describe("staying authorized", () => {
  it("closes as denied on a revoke, drops input that arrived meanwhile, and leaves the tab running", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    const pending = Promise.withResolvers<AppOsFailure>();
    h.authorize.mockReturnValue(pending.promise);
    h.grantsChanged();
    peer.type("t", "after-revoke\r");
    await settle();
    expect(typed(h)).toEqual([]);
    pending.resolve(needsApproval());
    await vi.waitFor(() => expect(peer.closedWith("t")).toEqual(["denied"]));
    expect(typed(h)).toEqual([]);
    expect(h.attachments[0]!.closed).toBe(true);
    expect(Object.keys(h.runtime)).toEqual(["listWorkspaces", "attach"]);
    expect(h.attachments[0]!.sent).toEqual([]);
  });

  it("delivers held input in order when the app keeps its access", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    h.grantsChanged();
    peer.type("t", "a");
    peer.type("t", "b");
    await vi.waitFor(() => expect(typed(h).join("")).toBe("ab"));
    expect(peer.closedWith("t")).toEqual([]);
  });

  it("refuses a frame of the wrong shape while a check is pending, without holding it", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    const pending = Promise.withResolvers<Awaited<ReturnType<Harness["authorize"]>>>();
    h.authorize.mockReturnValueOnce(pending.promise);
    h.grantsChanged();
    for (let index = 0; index < 40; index++) peer.send({ type: "data", id: "t", frame: { type: "input", data: 1 } });
    expect(peer.received.t!.at(-1)).toMatchObject({ type: "error", code: "invalid_request" });
    peer.type("t", "held");
    pending.resolve({ ok: true, app: { identity: "my-terminal" }, scope: "terminal.control" });
    await vi.waitFor(() => expect(typed(h)).toEqual(["held"]));
  });

  it("bounds input held during a check", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    h.authorize.mockReturnValue(new Promise(() => {}));
    h.grantsChanged();
    for (let index = 0; index < 40; index++) peer.type("t", "x".repeat(60_000));
    expect(peer.closedWith("t")).toEqual(["overflow"]);
    expect(typed(h)).toEqual([]);
  });

  it("ignores changes to other apps, and a check for a replaced app closes the stream", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    h.authorize.mockClear();
    h.grantsChanged("another-app");
    expect(h.authorize).not.toHaveBeenCalled();
    h.authorize.mockResolvedValue({ ok: true, app: { identity: "replacement" }, scope: "terminal.control" });
    h.grantsChanged();
    await vi.waitFor(() => expect(peer.closedWith("t")).toEqual(["conflict"]));
  });

  it.each([
    ["by the authorizer", appOsFailure("conflict")],
    ["under another identity", { ok: true as const, app: { identity: "replacement" }, scope: "terminal.control" as const }],
  ])("refuses an open with conflict when the app is replaced before the terminal is taken, %s", async (_name, replaced) => {
    const h = await appOsHarness();
    h.authorize.mockResolvedValue(replaced);
    h.authorize.mockResolvedValueOnce({ ok: true, app: { identity: "my-terminal" }, scope: "terminal.control" });
    const peer = await h.connect();
    peer.open("t");
    await vi.waitFor(() => expect(peer.refusedWith("t")).toEqual(["conflict"]));
    expect(h.attachments).toEqual([]);
  });

  it("checks the socket's own installation at every open and grant change", async () => {
    const h = await appOsHarness();
    const other = "b".repeat(64);
    const peers = [await h.connect(), await h.connect("app=my-terminal", `&installation=${other}`)];
    for (const peer of peers) await peer.opened("t");
    h.authorize.mockClear();
    h.grantsChanged();
    expect(h.authorize.mock.calls.map((call) => call[3])).toEqual([INSTALLATION, other]);
    h.authorize.mockImplementation(async (app, _operation, _input, installation) => installation === other
      ? { ok: true, app: { identity: app }, scope: "terminal.control" } : appOsFailure("conflict"));
    h.grantsChanged();
    await vi.waitFor(() => expect(peers[0]!.closedWith("t")).toEqual(["conflict"]));
    peers[0]!.open("again");
    await vi.waitFor(() => expect(peers[0]!.refusedWith("again")).toEqual(["conflict"]));
    expect(peers[1]!.closedWith("t")).toEqual([]);
  });

  it("follows grants under the authorizer's identity when the app connected by an alias", async () => {
    const h = await appOsHarness();
    h.authorize.mockResolvedValue({ ok: true, app: { identity: "games/chess" }, scope: "terminal.control" });
    const peer = await h.connect("app=chess");
    await peer.opened("t");
    h.authorize.mockResolvedValue(appOsFailure("denied"));
    h.grantsChanged("games/chess");
    await vi.waitFor(() => expect(peer.closedWith("t")).toEqual(["denied"]));
  });

  describe("on a timer", () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });
    afterEach(() => { vi.useRealTimers(); });
    const openedWithFakeTimers = async (h: Harness) => {
      const peer = await h.connect();
      peer.open("t");
      for (let turn = 0; turn < 5_000 && !peer.has("opened", "t"); turn++) await new Promise((resolve) => setImmediate(resolve));
      expect(peer.has("opened", "t")).toBe(true);
      return peer;
    };

    it.each([
      ["denied", "trust is lost", async () => appOsFailure("denied")],
      ["conflict", "the app is replaced", async (_app: string, _operation: string, _input: unknown, installation: string) =>
        installation === INSTALLATION ? appOsFailure("conflict") : appOsFailure("unavailable")],
      ["denied", "the declaration is removed", async () => appOsFailure("undeclared", "terminal.control")],
      ["unavailable", "the check itself fails", async () => { throw new Error("EACCES"); }],
      ["unavailable", "grants cannot be read", async () => appOsFailure("unavailable")],
    ])("closes as %s within 5 s when %s", async (reason, _name, check) => {
      const h = await appOsHarness();
      const peer = await openedWithFakeTimers(h);
      h.authorize.mockImplementation(check);
      await vi.advanceTimersByTimeAsync(APP_OS_REAUTHORIZE_MS);
      expect(peer.closedWith("t")).toEqual([reason]);
      expect(h.attachments[0]!.closed).toBe(true);
    });

    it("closes as unavailable when a check never answers, and keeps checking while it passes", async () => {
      const h = await appOsHarness();
      const peer = await openedWithFakeTimers(h);
      await vi.advanceTimersByTimeAsync(4 * APP_OS_REAUTHORIZE_MS);
      expect(h.authorize.mock.calls.length).toBeGreaterThanOrEqual(5);
      expect(peer.closedWith("t")).toEqual([]);
      h.authorize.mockReturnValue(new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(2 * APP_OS_REAUTHORIZE_MS);
      expect(peer.closedWith("t")).toEqual(["unavailable"]);
    });

    it("holds input from the moment its last check is 5 s old until the next one passes, and keeps showing output", async () => {
      const h = await appOsHarness();
      const peer = await openedWithFakeTimers(h);
      const next = Promise.withResolvers<Awaited<ReturnType<Harness["authorize"]>>>();
      h.authorize.mockReturnValueOnce(next.promise);
      await vi.advanceTimersByTimeAsync(APP_OS_REAUTHORIZE_MS);
      peer.type("t", "held");
      h.attachments[0]!.emit(output(7, "still shown"));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(typed(h)).toEqual([]);
      expect(peer.received.t!.at(-1)).toEqual(output(7, "still shown"));
      next.resolve({ ok: true, app: { identity: "my-terminal" }, scope: "terminal.control" });
      await vi.advanceTimersByTimeAsync(1);
      expect(typed(h)).toEqual(["held"]);
    });

    it("ignores a check that passes after its time, also when the timer for that is late", async () => {
      const h = await appOsHarness();
      const peer = await openedWithFakeTimers(h);
      const late = Promise.withResolvers<Awaited<ReturnType<Harness["authorize"]>>>();
      h.authorize.mockReturnValueOnce(late.promise);
      h.grantsChanged();
      peer.type("t", "held");
      vi.setSystemTime(Date.now() + APP_OS_REAUTHORIZE_MS);
      late.resolve({ ok: true, app: { identity: "my-terminal" }, scope: "terminal.control" });
      await vi.advanceTimersByTimeAsync(0);
      expect([typed(h), peer.closedWith("t")]).toEqual([[], ["unavailable"]]);
    });

    it("keeps a slot for a check that ran out of time until that check settles", async () => {
      const h = await appOsHarness();
      const peer = await h.connect();
      const hung = Promise.withResolvers<AppOsFailure>();
      h.authorize.mockReturnValue(hung.promise);
      for (let index = 0; index < APP_OS_STREAMS_PER_DOCUMENT; index++) peer.open(`s${index}`);
      await vi.advanceTimersByTimeAsync(APP_OS_REAUTHORIZE_MS);
      expect(peer.refusedWith("s0")).toEqual(["unavailable"]);
      peer.open("more");
      expect(peer.refusedWith("more")).toEqual(["busy"]);
      hung.resolve(appOsFailure("denied"));
      await vi.advanceTimersByTimeAsync(0);
      peer.open("after");
      expect(peer.refusedWith("after")).toEqual([]);
    });

    it("checks before input when its timer is late, as after a suspended computer", async () => {
      const h = await appOsHarness();
      const peer = await openedWithFakeTimers(h);
      h.authorize.mockResolvedValue(needsApproval());
      vi.setSystemTime(Date.now() + APP_OS_REAUTHORIZE_MS);
      peer.type("t", "late");
      await vi.advanceTimersByTimeAsync(0);
      expect(peer.closedWith("t")).toEqual(["denied"]);
      expect(typed(h)).toEqual([]);
    });

    it("checks input again that waited for project admission", async () => {
      const waits: Array<() => void> = [];
      let wait = false;
      const h = await appOsHarness({}, { withWorkspace: async (_owner: string, _workspace: string, _action: string, run: () => Promise<unknown>) => {
        if (wait) await new Promise<void>((resolve) => { waits.push(resolve); });
        return run();
      } });
      const peer = await openedWithFakeTimers(h);
      wait = true;
      peer.type("t", "waiting");
      await vi.advanceTimersByTimeAsync(1);
      expect(waits).toHaveLength(1);
      h.authorize.mockReturnValue(new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(APP_OS_REAUTHORIZE_MS);
      waits[0]!();
      await vi.advanceTimersByTimeAsync(APP_OS_REAUTHORIZE_MS);
      expect(typed(h)).toEqual([]);
      expect(peer.closedWith("t")).toEqual(["unavailable"]);
    });

    it("closes within 5 s of a grant change that no check answers, whatever else changes meanwhile", async () => {
      const h = await appOsHarness();
      const peer = await openedWithFakeTimers(h);
      h.authorize.mockReturnValue(new Promise(() => {}));
      h.grantsChanged();
      await vi.advanceTimersByTimeAsync(APP_OS_REAUTHORIZE_MS - 1_000);
      h.grantsChanged();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(peer.closedWith("t")).toEqual(["unavailable"]);
    });

    it("answers unavailable when a source never has anything to show", async () => {
      const h = await appOsHarness();
      h.listWorkspaces.mockReturnValue(new Promise(() => {}));
      const peer = await h.connect();
      peer.open("e", {}, "terminal.events");
      await vi.advanceTimersByTimeAsync(APP_OS_GATEWAY_TIMEOUT_MS - 1);
      expect(peer.of("e")).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(peer.refusedWith("e")).toEqual(["unavailable"]);
      expect(h.hub.size()).toBe(0);
    });

    it("gives shutdown notices a second to leave, and no longer", async () => {
      const h = await appOsHarness();
      const peers = [await openedWithFakeTimers(h), await openedWithFakeTimers(h)];
      for (const [index, peer] of peers.entries()) {
        peer.hold();
        // More than the socket takes at once, so a notice has to wait.
        h.attachments[index]!.emit(snapshot("s".repeat(1024 * 1024)));
      }
      const closed = vi.fn();
      void Promise.resolve(h.socket.close()).then(closed);
      expect(h.attachments[0]!.closed).toBe(true);
      await vi.advanceTimersByTimeAsync(500);
      expect(peers[0]!.raw.close).not.toHaveBeenCalled();
      peers[0]!.release();
      expect(peers[0]!.closedWith("t")).toEqual(["unavailable"]);
      expect(peers[0]!.raw.close).toHaveBeenCalledWith(1001, expect.any(String));
      await vi.advanceTimersByTimeAsync(0);
      expect(closed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      expect(peers[1]!.raw.terminate).toHaveBeenCalled();
      expect(closed).toHaveBeenCalled();
    });

    it("counts sockets that only send pings, for as long as they do", async () => {
      const h = await appOsHarness();
      const idle = await connectAll(h, Array.from({ length: APP_OS_SOCKETS }, (_, index) => `app${index % (APP_OS_SOCKETS / APP_OS_SOCKETS_PER_APP)}`));
      for (let elapsed = 0; elapsed <= 2 * APP_OS_SOCKET_IDLE_MS; elapsed += 30_000) {
        await vi.advanceTimersByTimeAsync(30_000);
        for (const peer of idle) peer.send({ type: "ping" });
        expect((await h.connect("app=new")).response.status).toBe(429);
      }
      expect(idle.every((peer) => peer.raw.close.mock.calls.length === 0)).toBe(true);
      expect(h.authorize).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(APP_OS_SOCKET_IDLE_MS + 5_000);
      expect((await h.connect("app=new")).frames).toEqual([{ type: "ready" }]);
    });

    it("evicts a socket after 90 s without a frame, and a ping keeps it", async () => {
      const h = await appOsHarness();
      const idle = await openedWithFakeTimers(h);
      const active = await h.connect("app=active");
      await vi.advanceTimersByTimeAsync(APP_OS_SOCKET_IDLE_MS - 10_000);
      active.send({ type: "ping" });
      expect(active.frames.at(-1)).toEqual({ type: "pong" });
      expect(idle.raw.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(idle.raw.close).toHaveBeenCalledWith(1001, expect.any(String));
      expect(h.attachments[0]!.closed).toBe(true);
      expect(active.raw.close).not.toHaveBeenCalled();
    });
  });
});

describe("a stream whose source ended while its output is queued", () => {
  async function ending() {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    peer.hold();
    h.attachments[0]!.emit(snapshot("s".repeat(1024 * 1024)));
    h.attachments[0]!.emit({ type: "exit", exitCode: 0 });
    h.attachments[0]!.input.onClose();
    expect([h.attachments[0]!.closed, peer.closedWith("t")]).toEqual([true, []]);
    const held = peer.frames.length;
    return { h, peer, sentLater: () => peer.frames.slice(held).map((frame) => frame.type === "closed" ? `closed:${frame.reason}` : frame.type) };
  }

  it("drops what is not sent yet when the app loses its access", async () => {
    const { h, peer, sentLater } = await ending();
    h.authorize.mockResolvedValue(needsApproval());
    h.grantsChanged();
    await settle();
    peer.release();
    expect(sentLater()).toEqual(["closed:denied"]);
  });

  it("drops it when the app closes the stream, and takes a new stream of that ID after the final frame only", async () => {
    const { peer, sentLater } = await ending();
    peer.send({ type: "close", id: "t" });
    peer.release();
    expect(sentLater()).toEqual(["closed:closed"]);
    await peer.opened("t");
    expect(peer.raw.close).not.toHaveBeenCalled();
    for (const closing of [false, true]) {
      const other = await ending();
      if (closing) other.peer.send({ type: "close", id: "t" });
      other.peer.open("t");
      expect(other.peer.raw.close).toHaveBeenCalledWith(1003, expect.any(String));
    }
  });

  it("sends all of it while the app keeps its access, and frees the slot once it is written", async () => {
    const { h, peer, sentLater } = await ending();
    h.grantsChanged();
    await settle();
    for (let index = 1; index < APP_OS_STREAMS_PER_DOCUMENT; index++) peer.open(`s${index}`);
    peer.open("more");
    peer.release();
    expect(sentLater().at(-1)).not.toBe("closed:denied");
    expect([peer.closedWith("t"), peer.refusedWith("more"), peer.received.t!.at(-1)]).toEqual([["ended"], ["busy"], { type: "exit", exitCode: 0 }]);
    peer.open("after");
    expect(peer.refusedWith("after")).toEqual([]);
  });
});

describe("output limits", () => {
  it("closes only the stream that falls behind", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("busy");
    await peer.opened("quiet");
    peer.hold();
    let sent = 0;
    for (let seq = 0; seq < 100 && !h.attachments[0]!.closed; seq++) {
      h.attachments[0]!.emit(output(seq, "x".repeat(32 * 1024)));
      sent += 32 * 1024;
    }
    expect(h.attachments[0]!.closed).toBe(true);
    expect(sent).toBeGreaterThan(MAX_APP_OS_STREAM_BUFFER_BYTES - 64 * 1024);
    expect(sent).toBeLessThan(MAX_APP_OS_STREAM_BUFFER_BYTES + 64 * 1024);
    h.attachments[1]!.emit(output(1, "still here"));
    peer.release();
    expect(peer.closedWith("busy")).toEqual(["overflow"]);
    expect(peer.closedWith("quiet")).toEqual([]);
    expect(peer.received.quiet!.at(-1)).toEqual(output(1, "still here"));
    h.attachments[1]!.emit(output(2, "and after"));
    expect(peer.received.quiet!.at(-1)).toEqual(output(2, "and after"));
    // Nothing for a closed stream follows its `closed` frame.
    expect(peer.of("busy").at(-1)).toMatchObject({ type: "closed" });
  });

  it("does not count a snapshot in flight, but bounds what queues behind it", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    await peer.opened("overrun");
    peer.hold();
    const ansi = "s".repeat(4 * 1024 * 1024);
    for (const attachment of h.attachments) {
      attachment.emit(snapshot(ansi));
      attachment.emit(output(2, "behind the snapshot"));
    }
    expect(h.attachments.map((attachment) => attachment.closed)).toEqual([false, false]);
    for (let seq = 3; seq < 60; seq++) h.attachments[1]!.emit(output(seq, "x".repeat(32 * 1024)));
    expect(h.attachments.map((attachment) => attachment.closed)).toEqual([false, true]);
    peer.release();
    expect(peer.closedWith("overrun")).toEqual(["overflow"]);
    expect(peer.received.t!.slice(-2)).toEqual([snapshot(ansi), output(2, "behind the snapshot")]);
  });

  it("counts a second snapshot that arrives while the first is in flight", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    peer.hold();
    h.attachments[0]!.emit(snapshot("a".repeat(2 * 1024 * 1024)));
    h.attachments[0]!.emit(snapshot("b".repeat(2 * 1024 * 1024)));
    peer.release();
    expect(peer.closedWith("t")).toEqual(["overflow"]);
  });

  it("interleaves a large snapshot with its siblings' output", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("big");
    await peer.opened("small");
    peer.hold();
    h.attachments[0]!.emit(snapshot("s".repeat(4 * 1024 * 1024)));
    h.attachments[1]!.emit(output(1, "prompt"));
    peer.release();
    const order = peer.frames.map((frame) => "id" in frame ? `${frame.type}:${frame.id}` : frame.type);
    expect(order.indexOf("event:small", order.indexOf("chunk:big"))).toBeLessThan(order.lastIndexOf("chunk:big") - 20);
    expect(peer.received.small!.at(-1)).toEqual(output(1, "prompt"));
  });

  it("evicts a dead peer without affecting another socket", async () => {
    const h = await appOsHarness();
    const dead = await h.connect();
    const alive = await h.connect();
    await dead.opened("t");
    await alive.opened("t");
    dead.raw.failSend = true;
    expect(() => h.attachments[0]!.emit(output(1, "x"))).not.toThrow();
    expect(dead.raw.terminate).toHaveBeenCalled();
    expect(h.attachments[0]!.closed).toBe(true);
    const sends = dead.raw.send.mock.calls.length;
    h.attachments[0]!.emit(output(2, "y"));
    expect(dead.raw.send.mock.calls.length).toBe(sends);
    h.attachments[1]!.emit(output(1, "fine"));
    expect(alive.received.t!.at(-1)).toEqual(output(1, "fine"));
  });

  it("evicts a peer that keeps sending but never reads", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    peer.hold();
    for (let index = 0; index < 20_000 && !peer.raw.terminate.mock.calls.length; index++) {
      peer.open(`s${index}`, {}, "terminal.nothing");
    }
    expect(peer.raw.terminate).toHaveBeenCalled();
  });
});

describe("shutdown", () => {
  it("detaches streams and closes sockets synchronously, and accepts nothing after", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    await peer.opened("t");
    await peer.opened("e", {}, "terminal.events");
    h.socket.close();
    expect([peer.closedWith("t"), peer.closedWith("e")]).toEqual([["unavailable"], ["unavailable"]]);
    expect(peer.raw.close).toHaveBeenCalledWith(1001, expect.any(String));
    expect(h.attachments[0]!.closed).toBe(true);
    expect(h.hub.size()).toBe(0);
    expect(h.ownership.attachedViewerCount()).toBe(0);
    expect(h.grantListeners.size).toBe(0);
    const late = await h.connect();
    expect(late.response.status).toBe(503);
  });
});

describe("over a real WebSocket", () => {
  async function serveSocket(test: (tools: {
    h: Harness; url: string; connect(path: string): WebSocket; refusal(path: string): Promise<number>;
  }) => Promise<void>) {
    const app = new Hono();
    const ws = createNodeWebSocket({ app });
    app.use("*", authMiddleware("test-token"));
    const h = await appOsHarness({ app, upgradeWebSocket: withMaxPayload(ws, MAX_APP_OS_CLIENT_FRAME_BYTES) });
    app.get("/ws/other", ws.upgradeWebSocket(() => ({ onMessage: (event, peer) => { peer.send(String(String(event.data).length)); } })));
    app.get("/ws/app-os/extra", (c) => c.text("reached"));
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    ws.injectWebSocket(server);
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no listener");
    const connect = (path: string) => new WebSocket(`ws://127.0.0.1:${address.port}${path}`);
    const refusal = async (path: string) => {
      const socket = connect(path);
      socket.on("error", () => { /* The refused upgrade is reported below. */ });
      const [, response] = await once(socket, "unexpected-response") as [unknown, { statusCode: number }];
      socket.terminate();
      return response.statusCode;
    };
    try { await test({ h, url: `http://127.0.0.1:${address.port}`, connect, refusal }); }
    finally { await h.socket.close(); await new Promise<void>((resolve) => { server.close(() => resolve()); }); }
  }
  const PATH = `/ws/app-os?app=my-terminal&installation=${INSTALLATION}`;

  it("refuses the upgrade at the socket limit, and counts sockets that subscribe to nothing", () =>
    serveSocket(async ({ url, connect, refusal }) => {
      // Not upgrades, so they take no place.
      for (let index = 0; index <= APP_OS_SOCKETS_PER_APP; index++) {
        expect((await fetch(`${url}${PATH}`, { headers: { authorization: "Bearer test-token" }, signal: AbortSignal.timeout(5_000) })).status).toBe(404);
      }
      const idle = Array.from({ length: APP_OS_SOCKETS_PER_APP }, () => connect(`${PATH}&token=test-token`));
      await Promise.all(idle.map((socket) => once(socket, "open")));
      for (const socket of idle) {
        const pong = new Promise<void>((resolve) => { socket.on("message", (data) => { if (String(data).includes("pong")) resolve(); }); });
        socket.send(JSON.stringify({ type: "ping" }));
        await pong;
      }
      expect(await refusal(`${PATH}&token=test-token`)).toBe(429);
      idle[0]!.close();
      await once(idle[0]!, "close");
      await once(connect(`${PATH}&token=test-token`), "open");
    }));

  it("refuses an oversized message before it is complete, and leaves other routes alone", () =>
    serveSocket(async ({ h, url, connect }) => {
      const other = new WebSocket(`${url.replace("http", "ws")}/ws/other`, { headers: { authorization: "Bearer test-token" } });
      await once(other, "open");
      other.send("x".repeat(1024 * 1024));
      expect(String((await once(other, "message"))[0])).toBe(String(1024 * 1024));
      other.close();
      const socket = connect(`${PATH}&token=test-token`);
      await once(socket, "open");
      const part = "x".repeat(16 * 1024);
      const closed = once(socket, "close", { signal: AbortSignal.timeout(5_000) });
      // Never finished, so only a limit in the receiver can notice.
      for (let sent = 0; sent <= MAX_APP_OS_CLIENT_FRAME_BYTES; sent += part.length) socket.send(part, { fin: false });
      expect((await closed)[0]).toBe(1009);
      expect(h.attachments).toEqual([]);
    }));

  it("accepts the query token on exactly this path", () =>
    serveSocket(async ({ h, connect, refusal }) => {
      expect(await refusal(PATH)).toBe(401);
      expect(await refusal(`${PATH}&token=wrong`)).toBe(401);
      expect(await refusal("/ws/app-os/extra?token=test-token")).toBe(401);
      const socket = connect(`${PATH}&token=test-token`);
      const frames: Array<{ type: string }> = [];
      socket.on("message", (data) => { frames.push(JSON.parse(String(data))); });
      await once(socket, "open");
      socket.send(JSON.stringify({ type: "open", id: "t", operation: "terminal.tab.attach", input: ATTACH }));
      await vi.waitFor(() => expect(frames.map((frame) => frame.type)).toEqual(["ready", "opened", "event", "event", "event"]));
      socket.close();
      await vi.waitFor(() => expect(h.attachments[0]!.closed).toBe(true));
    }));
});
