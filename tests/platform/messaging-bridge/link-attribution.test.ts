import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "../native-platform-db-test-helper.js";
import { createFakeBridgeHost, json, waitForAbort } from "./fake-bridge-host.js";
import { createHarness, seedMachines } from "./harness.js";

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const route = (network: string, suffix: string) => new RegExp(`^${escape(`/bridges/${network}/_matrix/provision/v3${suffix}`)}$`);
const QR_STEP = {
  type: "display_and_wait", step_id: "fi.mau.whatsapp.login.qr", txn_id: "bls_qr1",
  instructions: "Scan the QR code", display_and_wait: { type: "qr", data: "2@qr,abc" },
};
const PHONE_STEP = {
  type: "user_input", step_id: "fi.mau.telegram.login.phone", txn_id: "bls_phone",
  user_input: { fields: [{ type: "phone_number", id: "phone_number", name: "Phone number" }] },
};
const complete = (processId: string, loginId: string) => ({ login_id: processId, type: "complete", step_id: "done", complete: { user_login_id: loginId } });
const gone = () => json({ errcode: "M_NOT_FOUND", error: "Login not found" }, 404);
const whoami = (...ids: string[]) => json({ logins: ids.map(id => ({ id, name: id, state: { state_event: "CONNECTED" } })) });

/** A login is attributed to a process, and logged out for a cancel, only on evidence tied to that exact process. */
describe("messaging bridge platform routes: which login a process produced", () => {
  let db: PlatformDB;
  const shutdowns: Array<() => void | Promise<void>> = [];

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await seedMachines(db);
  });

  afterEach(async () => {
    for (const shutdown of shutdowns.splice(0)) await shutdown();
    await destroyTestPlatformDb(db);
  });

  async function instance(options: Parameters<typeof createHarness>[1] = {}) {
    const created = await createHarness(db, options);
    shutdowns.push(created.shutdown);
    return created;
  }
  const logouts = (host: ReturnType<typeof createFakeBridgeHost>) => host.requests.filter(request => request.url.pathname.includes("/logout/")).map(request => request.url.pathname.split("/").pop());

  it("never reports or logs out an account linked before a relink started when the cancelled process vanishes", async () => {
    const { call, host } = await instance();
    host.loginIds.whatsapp = ["15550100"];
    host.on("GET", route("whatsapp", "/whoami"), () => whoami("15550100"));
    host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: "wa1", ...QR_STEP }));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    host.on("POST", route("whatsapp", `/login/step/wa1/${QR_STEP.step_id}/display_and_wait`), async () => (await held, gone()));
    host.on("POST", route("whatsapp", "/login/cancel/wa1"), () => json({}));
    host.on("POST", route("whatsapp", "/logout/15550100"), () => json({}));
    await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });

    const step = call("/whatsapp/login/step", { method: "POST", body: { loginProcessId: "wa1", stepId: QR_STEP.step_id } });
    await vi.waitFor(() => expect(host.requests.some(request => request.url.pathname.includes("/login/step/wa1/"))).toBe(true));
    expect((await call("/whatsapp/login/cancel", { method: "POST", body: { loginProcessId: "wa1" } })).body).toEqual({ ok: true });
    release();
    expect((await step).status).toBe(409);
    expect(logouts(host)).toEqual([]);
  });

  it("does not hand one attempt's login to another attempt whose process vanished, nor log it out on cancel", async () => {
    const { call, host } = await instance();
    for (const id of ["wa1", "wa2"]) {
      host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: id, ...QR_STEP }));
      await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });
    }
    host.on("POST", route("whatsapp", `/login/step/wa1/${QR_STEP.step_id}/display_and_wait`), () => json(complete("wa1", "15550100")));
    host.on("POST", route("whatsapp", `/login/step/wa2/${QR_STEP.step_id}/display_and_wait`), () => gone());
    host.on("GET", route("whatsapp", "/whoami"), () => whoami("15550100"));
    host.on("POST", route("whatsapp", "/login/cancel/wa2"), () => gone());
    host.on("POST", route("whatsapp", "/logout/15550100"), () => json({}));

    expect((await call("/whatsapp/login/step", { method: "POST", body: { loginProcessId: "wa1", stepId: QR_STEP.step_id } })).body.step)
      .toEqual({ type: "complete", loginId: "15550100" });
    expect((await call("/whatsapp/login/step", { method: "POST", body: { loginProcessId: "wa2", stepId: QR_STEP.step_id } })).body.step)
      .toEqual({ type: "failed", reason: "expired" });
    await call("/whatsapp/login/cancel", { method: "POST", body: { loginProcessId: "wa2" } });
    expect(logouts(host)).toEqual([]);
  });

  it("logs out the account a cancelled QR login linked after its poll window closed", async () => {
    const { call, host } = await instance({ stepWaitMs: 20 });
    host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: "wa1", ...QR_STEP }));
    host.on("POST", route("whatsapp", `/login/step/wa1/${QR_STEP.step_id}/display_and_wait`), (_request, signal) => waitForAbort(signal));
    let linked: string[] = [];
    host.on("GET", route("whatsapp", "/whoami"), () => whoami(...linked));
    // The scan committed the login, so the bridge already forgot the process.
    host.on("POST", route("whatsapp", "/login/cancel/wa1"), () => gone());
    host.on("POST", route("whatsapp", "/logout/15550100"), () => json({}));
    await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });
    expect((await call("/whatsapp/login/step", { method: "POST", body: { loginProcessId: "wa1", stepId: QR_STEP.step_id } })).body.step.type).toBe("display_and_wait");

    linked = ["15550100"];
    expect((await call("/whatsapp/login/cancel", { method: "POST", body: { loginProcessId: "wa1" } })).body).toEqual({ ok: true });
    expect(logouts(host)).toEqual(["15550100"]);
    await call("/whatsapp/login/cancel", { method: "POST", body: { loginProcessId: "wa1" } });
    expect(logouts(host)).toEqual(["15550100"]);
  });

  it("keeps a cancellation the bridge could not confirm and finishes it on the next sweep", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { call, host } = await instance({ stepWaitMs: 20 });
      host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: "wa1", ...QR_STEP }));
      let bridgeUp = false;
      host.on("POST", route("whatsapp", "/login/cancel/wa1"), () => bridgeUp ? gone() : json({ errcode: "M_UNKNOWN", error: "down" }, 502));
      host.on("GET", route("whatsapp", "/whoami"), () => whoami("15550100"));
      host.on("POST", route("whatsapp", "/logout/15550100"), () => json({}));
      await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });
      await call("/whatsapp/login/cancel", { method: "POST", body: { loginProcessId: "wa1" } });
      expect(logouts(host)).toEqual([]);

      bridgeUp = true;
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(logouts(host)).toEqual(["15550100"]));
    } finally {
      vi.useRealTimers();
    }
  });

  /** Runs `body` with the sweeper's interval faked; `sweep()` starts one sweep. */
  async function withSweeps(body: (sweep: () => Promise<void>) => Promise<void>) {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await body(async () => {
        await new Promise(resolve => setTimeout(resolve, 100));
        await vi.advanceTimersByTimeAsync(60_000);
      });
    } finally {
      vi.useRealTimers();
    }
  }
  /** `cancelling` is retried by the sweeper; `cancelled` is settled. */
  const loginState = async (id: string) => (await sql<{ state: string }>`SELECT state FROM messaging_bridge_logins WHERE process_id = ${id}`.execute(db.kysely)).rows[0]?.state;
  const failed = () => json({ errcode: "M_UNKNOWN", error: "down" }, 502);

  it("keeps a link that completes during its cancel pending until a sweep logs it out", () => withSweeps(async (sweep) => {
    const { call, host } = await instance();
    host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: "wa1", ...QR_STEP }));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    host.on("POST", route("whatsapp", `/login/step/wa1/${QR_STEP.step_id}/display_and_wait`), async () => (await held, json(complete("wa1", "15550100"))));
    host.on("POST", route("whatsapp", "/login/cancel/wa1"), () => gone());
    let linked: string[] = [];
    host.on("GET", route("whatsapp", "/whoami"), () => whoami(...linked));
    let bridgeUp = false;
    host.on("POST", route("whatsapp", "/logout/15550100"), () => bridgeUp ? json({}) : failed());
    await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });
    const step = call("/whatsapp/login/step", { method: "POST", body: { loginProcessId: "wa1", stepId: QR_STEP.step_id } });
    await vi.waitFor(() => expect(host.requests.some(request => request.url.pathname.includes("/login/step/wa1/"))).toBe(true));
    await call("/whatsapp/login/cancel", { method: "POST", body: { loginProcessId: "wa1" } });
    linked = ["15550100"];
    release();
    expect((await step).status).toBe(409);
    expect(logouts(host)).toEqual(["15550100"]);
    expect(await loginState("wa1")).toBe("cancelling");

    bridgeUp = true;
    await sweep();
    await vi.waitFor(async () => expect(await loginState("wa1")).toBe("cancelled"));
    expect(logouts(host)).toEqual(["15550100", "15550100"]);
  }));

  it("retries a failed cancel logout for that attempt's login only, and settles once the bridge no longer lists it", () => withSweeps(async (sweep) => {
    const { call, host } = await instance({ stepWaitMs: 20 });
    host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: "wa1", ...QR_STEP }));
    host.on("POST", route("whatsapp", `/login/step/wa1/${QR_STEP.step_id}/display_and_wait`), (_request, signal) => waitForAbort(signal));
    host.on("POST", route("whatsapp", "/login/cancel/wa1"), () => gone());
    let linked = ["15550100"];
    host.on("GET", route("whatsapp", "/whoami"), () => whoami(...linked));
    host.on("POST", route("whatsapp", "/logout/15550100"), failed);
    host.on("POST", route("whatsapp", "/logout/15550199"), () => json({}));
    await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });
    await call("/whatsapp/login/step", { method: "POST", body: { loginProcessId: "wa1", stepId: QR_STEP.step_id } });
    await call("/whatsapp/login/cancel", { method: "POST", body: { loginProcessId: "wa1" } });
    await sweep();
    await vi.waitFor(() => expect(logouts(host)).toEqual(["15550100", "15550100"]));

    // That account went away and an unrelated one is linked now.
    linked = ["15550199"];
    await sweep();
    await vi.waitFor(async () => expect(await loginState("wa1")).toBe("cancelled"));
    expect(logouts(host)).toEqual(["15550100", "15550100"]);
  }));

  it("stops retrying a cancel logout that never succeeds once its marker expires, and logs it", () => withSweeps(async (sweep) => {
    let clock = Date.parse("2026-11-22T00:00:00.000Z");
    const { call, host, logs } = await instance({ stepWaitMs: 20, now: () => clock });
    host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: "wa1", ...QR_STEP }));
    host.on("POST", route("whatsapp", `/login/step/wa1/${QR_STEP.step_id}/display_and_wait`), (_request, signal) => waitForAbort(signal));
    host.on("POST", route("whatsapp", "/login/cancel/wa1"), () => gone());
    host.on("GET", route("whatsapp", "/whoami"), () => whoami("15550100"));
    host.on("POST", route("whatsapp", "/logout/15550100"), failed);
    await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });
    await call("/whatsapp/login/step", { method: "POST", body: { loginProcessId: "wa1", stepId: QR_STEP.step_id } });
    await call("/whatsapp/login/cancel", { method: "POST", body: { loginProcessId: "wa1" } });

    clock += 36 * 60_000;
    await sweep();
    await vi.waitFor(() => expect(logs.some(line => line.includes("gave up logging out a cancelled login"))).toBe(true));
    expect(await loginState("wa1")).toBeUndefined();
    expect(logouts(host)).toEqual(["15550100"]);
  }));

  it("never lets a step whose lease expired end or log out the login a newer request finished", async () => {
    let clock = Date.parse("2026-11-22T00:00:00.000Z");
    const host = createFakeBridgeHost();
    const first = await instance({ host, now: () => clock });
    const second = await instance({ host, now: () => clock });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    host.on("POST", route("telegram", "/login/start/phone"), () => json({ login_id: "tg1", ...PHONE_STEP }));
    host.on("POST", route("telegram", `/login/step/tg1/${PHONE_STEP.step_id}/user_input`), async () => {
      if ((calls += 1) === 1) return (await held, json(complete("tg1", "777")));
      return gone();
    });
    host.on("GET", route("telegram", "/whoami"), () => whoami("777"));
    host.on("POST", route("telegram", "/logout/777"), () => json({}));
    await first.call("/telegram/login/start", { method: "POST", body: { flowId: "phone" } });
    const body = { loginProcessId: "tg1", stepId: PHONE_STEP.step_id, fields: { phone_number: "+15550100" } };
    const stale = first.call("/telegram/login/step", { method: "POST", body });
    await vi.waitFor(() => expect(calls).toBe(1));

    clock += 41_000;
    expect((await second.call("/telegram/login/step", { method: "POST", body })).body.step).toEqual({ type: "complete", loginId: "777" });
    release();
    expect((await stale).status).toBe(409);
    expect(logouts(host)).toEqual([]);
  });

  it("logs out a completed login on a late cancel of its own process, unless it predates it or a newer process linked it again", async () => {
    const { call, host } = await instance();
    host.on("POST", route("telegram", "/logout/777"), () => json({}));
    host.on("GET", route("telegram", "/whoami"), () => whoami("777"));
    const link = async (id: string) => {
      host.on("POST", route("telegram", "/login/start/phone"), () => json({ login_id: id, ...PHONE_STEP }));
      host.on("POST", route("telegram", `/login/step/${id}/${PHONE_STEP.step_id}/user_input`), () => json(complete(id, "777")));
      host.on("POST", route("telegram", `/login/cancel/${id}`), () => gone());
      await call("/telegram/login/start", { method: "POST", body: { flowId: "phone" } });
      const done = await call("/telegram/login/step", { method: "POST", body: { loginProcessId: id, stepId: PHONE_STEP.step_id, fields: { phone_number: "+1" } } });
      expect(done.body.step).toEqual({ type: "complete", loginId: "777" });
    };
    await link("tg1");
    host.loginIds.telegram = ["777"];
    await link("tg2");
    // tg2 re-linked an account that existed when it started; tg2 then claimed what tg1 linked.
    for (const id of ["tg2", "tg1"]) await call("/telegram/login/cancel", { method: "POST", body: { loginProcessId: id } });
    expect(logouts(host)).toEqual([]);

    host.loginIds.telegram = [];
    await link("tg3");
    await call("/telegram/login/cancel", { method: "POST", body: { loginProcessId: "tg3" } });
    expect(logouts(host)).toEqual(["777"]);
  });

  it("reports a re-link of an account that needed re-linking as complete when its process vanishes between polls", async () => {
    const { call, host } = await instance();
    host.loginIds.whatsapp = ["15550100"];
    let state = "BAD_CREDENTIALS";
    host.on("GET", route("whatsapp", "/whoami"), () => json({ logins: [{ id: "15550100", name: "15550100", state: { state_event: state } }] }));
    host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: "wa1", ...QR_STEP }));
    host.on("POST", route("whatsapp", `/login/step/wa1/${QR_STEP.step_id}/display_and_wait`), () => (state = "CONNECTED", gone()));
    await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });

    expect((await call("/whatsapp/login/step", { method: "POST", body: { loginProcessId: "wa1", stepId: QR_STEP.step_id } })).body.step)
      .toEqual({ type: "complete", loginId: "15550100" });
  });

  it("keeps a vanished process for another poll when the owner's logins cannot be read", async () => {
    const { call, host } = await instance();
    let listed = 0;
    host.on("GET", route("whatsapp", "/whoami"), () => (listed++ === 0 ? json({ errcode: "M_UNKNOWN", error: "down" }, 500) : whoami("15550100")));
    host.on("POST", route("whatsapp", "/login/start/qr"), () => json({ login_id: "wa1", ...QR_STEP }));
    host.on("POST", route("whatsapp", `/login/step/wa1/${QR_STEP.step_id}/display_and_wait`), () => gone());
    await call("/whatsapp/login/start", { method: "POST", body: { flowId: "qr" } });

    const body = { loginProcessId: "wa1", stepId: QR_STEP.step_id };
    expect((await call("/whatsapp/login/step", { method: "POST", body })).status).toBe(502);
    expect((await call("/whatsapp/login/step", { method: "POST", body })).body.step).toEqual({ type: "complete", loginId: "15550100" });
  });
});
