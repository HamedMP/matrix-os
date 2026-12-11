import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_SOCKETS, APP_OS_SOCKETS_PER_APP } from "../../../packages/gateway/src/app-os/socket.js";
import { INSTALLATION, appOsHarness, cleanupHarness } from "./stream-harness.js";

// Fault detected: connections that outlive what the socket limits count, so that an app can pile them up.
type Harness = Awaited<ReturnType<typeof appOsHarness>>;
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(async () => { vi.useRealTimers(); await cleanupHarness(); });
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe("a socket the gateway closed", () => {
  /** A peer that does not answer the close. */
  async function unresponsive(h: Harness, app: string) {
    const peer = await h.connect(`app=${app}`);
    peer.raw.close.mockImplementation(() => {});
    peer.send("not json");
    expect(peer.raw.close).toHaveBeenCalledWith(1003, expect.any(String));
    return peer;
  }

  it("counts for its app until its transport has closed", async () => {
    const h = await appOsHarness();
    const peers = [];
    for (let index = 0; index < APP_OS_SOCKETS_PER_APP; index++) peers.push(await unresponsive(h, "one"));
    expect((await h.connect("app=one")).response.status).toBe(429);
    expect((await h.connect("app=two")).response.status).toBe(200);
    peers[0]!.drop();
    expect((await h.connect("app=one")).response.status).toBe(200);
    expect((await h.connect("app=one")).response.status).toBe(429);
  });

  it("counts overall, until it is terminated", async () => {
    const h = await appOsHarness();
    const peers = [];
    for (let index = 0; index < APP_OS_SOCKETS; index++) peers.push(await h.connect(`app=app${index}`));
    const [closing, dead] = peers as [typeof peers[0], typeof peers[0]];
    closing!.raw.close.mockImplementation(() => {});
    closing!.send("not json");
    expect((await h.connect("app=more")).response.status).toBe(429);
    dead!.raw.terminate.mockImplementation(() => {});
    dead!.raw.failSend = true;
    dead!.send({ type: "ping" });
    expect(dead!.raw.terminate).toHaveBeenCalled();
    expect((await h.connect("app=more")).response.status).toBe(200);
    expect((await h.connect("app=more")).response.status).toBe(429);
  });

  it("is terminated when it does not close within 10 s, and gives its place back then", async () => {
    const h = await appOsHarness();
    for (let index = 1; index < APP_OS_SOCKETS_PER_APP; index++) await h.connect("app=one");
    const peer = await unresponsive(h, "one");
    peer.raw.terminate.mockImplementation(() => {});
    await pass(9_999);
    expect((await h.connect("app=one")).response.status).toBe(429);
    await pass(1);
    expect(peer.raw.terminate).toHaveBeenCalledOnce();
    expect((await h.connect("app=one")).response.status).toBe(200);
  });
});

it("answers the upgrades that wait for their app when the gateway shuts down", async () => {
  const h = await appOsHarness({ resolveIdentity: () => new Promise(() => {}) });
  const statuses: number[] = [];
  for (const app of ["one", "two"]) {
    void Promise.resolve(h.app.request(`/ws/app-os?app=${app}&installation=${INSTALLATION}`)).then(({ status }) => { statuses.push(status); });
  }
  await pass();
  await h.socket.close();
  await pass();
  expect(statuses).toEqual([503, 503]);
});
