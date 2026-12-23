// The purchase flow's guards (spec 2796 E4): a purchase always ends, a server
// error after Apple charged never reads as a failure, a second tap never
// starts a second purchase, Restore spends one request per item it sent, and
// a newer server never breaks a shipped build. StoreKit is faked at the
// native module and the platform at HTTP (app-store-test-world.ts).
import { MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH } from "@matrix-os/contracts";

import * as listener from "@/lib/app-store/listener";
import * as purchase from "@/lib/app-store/purchase";
import * as restore from "@/lib/app-store/restore";
import { defaultSleep } from "@/lib/app-store/storekit";
import { createAppStoreWorld, type AppStoreWorld, type NativePurchase } from "./app-store-test-world";

const PLAN = "com.matrixos.mobile.plan.builder.monthly";
const PACK = "com.matrixos.mobile.credit.usd10";
const OTHER_PACK = "com.matrixos.mobile.credit.usd5";
const OTHER_OWNER = "0a0b0c0d-1111-4222-8333-444455556666";

let world: AppStoreWorld;
const waits: number[] = [];
const sleep = async (ms: number) => { waits.push(ms); };
const session = () => ({ getToken: world.getToken, sleep });

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** The outcome, or a failure if the flow is still waiting once everything queued has run. */
async function ended<T>(flow: Promise<T>): Promise<T> {
  let done = false;
  void flow.then(() => { done = true; }, () => { done = true; });
  for (let round = 0; round < 10 && !done; round += 1) await settle();
  if (!done) throw new Error("the purchase never ended");
  return flow;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  waits.length = 0;
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  world = createAppStoreWorld();
});

afterEach(() => {
  world.dispose();
  jest.restoreAllMocks();
});

describe("a purchase always ends", () => {
  it.each([
    ["another product", () => world.storeKit.receipt(OTHER_PACK, world.ownerToken)],
    ["this product in a state StoreKit calls unknown", () => world.storeKit.receipt(PACK, world.ownerToken, { purchaseState: "unknown" })],
    ["this product with another account's token", () => world.storeKit.receipt(PACK, OTHER_OWNER)],
  ])("waits for StoreKit's event when the purchase sheet returns %s, then reports awaiting approval", async (_, result) => {
    world.storeKit.respond = () => result();

    const outcome = await ended(purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session()));

    expect(outcome).toEqual({ kind: "awaiting_approval" });
    expect(waits).toEqual([purchase.PURCHASE_RESULT_WAIT_MS]);
    expect(world.platform.transactions).toEqual([]);
    expect(world.storeKit.listenerCount("purchase-updated")).toBe(0);
    expect(world.storeKit.listenerCount("purchase-error")).toBe(0);
  });

  it("reports a plan change Apple applies at the next renewal (a downgrade) as scheduled", async () => {
    await purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1" }, session());
    const [current] = [...world.storeKit.entitlements.values()];
    // StoreKit answers a downgrade with the current plan's transaction; Apple switches at renewal.
    world.storeKit.respond = () => [current];

    const outcome = await ended(purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_starter", regionSlug: "region_hel1" }, session()));

    expect(outcome).toEqual({ kind: "scheduled" });
    expect(world.platform.intents[1]).toMatchObject({ planSlug: "matrix_starter", originalTransactionId: current!.originalTransactionIdentifierIOS });
    expect(world.platform.transactions).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(world.storeKit.listenerCount("purchase-updated")).toBe(0);
  });

  it("keeps confirming when StoreKit's event came first and the server takes longer than the wait", async () => {
    world.storeKit.respond = (sku, token) => {
      world.storeKit.deliver(world.storeKit.charge(sku, token));
      return null;
    };
    let posted = 0;
    // Four failures: 15 s of retries, longer than the 10 s wait.
    world.platform.defaultAnswer = () => (posted++ < 4 ? "network_down" : "credited");

    const outcome = await ended(purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session()));

    expect(outcome).toEqual({ kind: "completed", status: "credited" });
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(world.storeKit.unfinished.size).toBe(0);
  });

  it.each([
    ["the purchase arrives", (token: string | null) => world.storeKit.deliver(world.storeKit.charge(PACK, token)), { kind: "completed", status: "credited" }],
    ["the purchase fails", () => world.storeKit.emit("purchase-error", { code: "network-error", message: "Offline", productId: PACK }), { kind: "unclear" }],
  ] as const)("stops the wait when %s after StoreKit returned nothing", async (_, then, expected) => {
    let token: string | null = null;
    world.storeKit.respond = (__, appAccountToken) => { token = appAccountToken; return null; };
    const stopped: number[] = [];
    const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
      signal?.addEventListener("abort", () => { stopped.push(ms); resolve(); });
    });

    const flow = purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, { getToken: world.getToken, sleep: wait });
    await settle();
    then(token);

    expect(await ended(flow)).toEqual(expected);
    expect(stopped).toEqual([purchase.PURCHASE_RESULT_WAIT_MS]);
  });

  it("ends a wait at once when its signal aborts, and clears its timer", async () => {
    jest.useFakeTimers();
    try {
      const controller = new AbortController();
      const waited = defaultSleep(purchase.PURCHASE_RESULT_WAIT_MS, controller.signal);
      expect(jest.getTimerCount()).toBe(1);
      controller.abort();
      expect(jest.getTimerCount()).toBe(0);
      await waited;
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("a server error after Apple charged", () => {
  it.each([500, 502, 504, 401])("retries a %s answer and confirms the purchase", async (status) => {
    let posted = 0;
    world.platform.defaultAnswer = () => (posted++ < 2 ? { http: status, body: status === 502 ? "<html>Bad gateway</html>" : undefined } : "credited");

    const outcome = await purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session());

    expect(outcome).toEqual({ kind: "completed", status: "credited" });
    expect(waits).toEqual([1_000, 2_000]);
    expect(world.storeKit.unfinished.size).toBe(0);
  });

  it("retries an answer that names no refusal code", async () => {
    let posted = 0;
    world.platform.defaultAnswer = () => (posted++ < 1 ? { http: 409 } : "credited");

    expect(await purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session())).toEqual({ kind: "completed", status: "credited" });
    expect(waits).toEqual([1_000]);
  });

  it("shows the purchase as confirming, and keeps it for StoreKit to hand over again, while the server keeps failing", async () => {
    world.platform.defaultAnswer = () => ({ http: 502 });

    const outcome = await purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session());

    expect(outcome).toEqual({ kind: "confirming" });
    expect(world.platform.transactions).toHaveLength(5);
    expect(world.storeKit.finished).toEqual([]);
    expect(world.storeKit.unfinished.size).toBe(1);
  });
});

describe("one purchase at a time", () => {
  /** Apple's sheet stays open until the test answers it. */
  function openSheet() {
    const sheet = deferred<NativePurchase | null>();
    let token: string | null = null;
    world.storeKit.respond = (_, appAccountToken) => { token = appAccountToken; return sheet.promise; };
    return {
      buy(): void {
        const bought = world.storeKit.charge(PACK, token);
        world.storeKit.deliver(bought);
        sheet.resolve(bought);
      },
    };
  }

  it("joins a second tap to the purchase already on screen", async () => {
    const sheet = openSheet();
    const first = purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session());
    await settle();
    const second = purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session());
    await settle();

    expect(world.platform.intents).toHaveLength(1);
    expect(world.storeKit.requests).toHaveLength(1);
    sheet.buy();
    expect(await ended(first)).toEqual({ kind: "completed", status: "credited" });
    expect(await ended(second)).toEqual({ kind: "completed", status: "credited" });
    expect(world.platform.transactions).toHaveLength(1);
  });

  it("gives a different purchase started meanwhile no outcome of the one on screen", async () => {
    const sheet = openSheet();
    const first = purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session());
    await settle();
    // Another screen asks for a plan while the credit sheet is open: nothing is bought for it.
    const other = purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1" }, session());

    expect(await ended(other)).toEqual({ kind: "failed" });
    expect(world.platform.intents).toHaveLength(1);
    sheet.buy();
    expect(await ended(first)).toEqual({ kind: "completed", status: "credited" });
  });

  it("keeps the sheet's purchase going through StoreKit errors that are not its own", async () => {
    const sheet = openSheet();
    const flow = purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session());
    await settle();

    // A refused second purchase, an error naming no product, and another product's failure.
    world.storeKit.emit("purchase-error", { code: "purchase-in-progress", message: "Another purchase is in progress", productId: PACK });
    world.storeKit.emit("purchase-error", { code: "network-error", message: "Offline" });
    world.storeKit.emit("purchase-error", { code: "network-error", message: "Offline", productId: OTHER_PACK });
    await settle();
    sheet.buy();

    expect(await ended(flow)).toEqual({ kind: "completed", status: "credited" });
  });

  it("asks the server for nothing when StoreKit does not connect", async () => {
    world.storeKit.module.initConnection = async () => false;
    // The connection is kept per launch: a fresh copy of the purchase code starts unconnected.
    let isolated!: typeof purchase;
    jest.isolateModules(() => { isolated = require("@/lib/app-store/purchase") as typeof purchase; });

    expect(await isolated.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session())).toEqual({ kind: "failed" });
    expect(world.platform.intents).toEqual([]);
    expect(world.storeKit.requests).toEqual([]);
  });
});

describe("whose purchase it is", () => {
  it("takes no other account's purchase of the same product as its own", async () => {
    let mine: NativePurchase | undefined;
    world.storeKit.respond = (sku, token) => {
      world.storeKit.deliver(world.storeKit.charge(sku, OTHER_OWNER));
      mine = world.storeKit.charge(sku, token);
      world.storeKit.deliver(mine);
      return mine;
    };

    expect(await purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session())).toEqual({ kind: "completed", status: "credited" });
    expect(world.platform.transactions).toEqual([{ transactionId: mine!.transactionId, intentId: world.platform.intentId(1) }]);
  });

  it("sends the intent only with the transaction that carries the owner's token", async () => {
    const stop = listener.startAppStoreTransactionListener(session());
    await settle();
    let outside: NativePurchase | undefined;
    let mine: NativePurchase | undefined;
    world.storeKit.respond = (sku, token) => {
      // Bought outside the app while the sheet is open: no token.
      outside = world.storeKit.charge(sku, null);
      world.storeKit.deliver(outside);
      mine = world.storeKit.charge(sku, token);
      world.storeKit.deliver(mine);
      return mine;
    };

    await purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session());
    await settle();

    expect(world.platform.transactions).toEqual(expect.arrayContaining([
      { transactionId: outside!.transactionId },
      { transactionId: mine!.transactionId, intentId: world.platform.intentId(1) },
    ]));
    expect(world.platform.transactions).toHaveLength(2);
    stop();
  });

  it("sends no original transaction that is not a number with a plan change", async () => {
    const held = world.storeKit.charge(PLAN, world.ownerToken, "not-a-number");
    await world.storeKit.module.finishTransaction(held, false);

    await purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_max", regionSlug: "region_hel1" }, session());

    expect(world.platform.intents).toEqual([{ kind: "plan", planSlug: "matrix_max", regionSlug: "region_hel1", intentId: world.platform.intentId(1) }]);
  });

  it("asks as a first purchase when StoreKit cannot list what it holds, and the server decides", async () => {
    world.storeKit.module.getAvailableItems = async () => { throw new Error("OPENIAP_ERROR_JSON:{\"code\":\"service-error\",\"message\":\"Down\"}"); };
    world.platform.intentRefusal = "billed_by_app_store";

    const outcome = await purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_max", regionSlug: "region_hel1" }, session());

    expect(outcome).toEqual({ kind: "refused", code: "billed_by_app_store", charged: false });
    expect(world.platform.intents).toEqual([{ kind: "plan", planSlug: "matrix_max", regionSlug: "region_hel1", intentId: expect.any(String) }]);
    expect(world.storeKit.requests).toEqual([]);
  });
});

describe("the launch listener's guards", () => {
  it("never sends a transaction too large for the server, and leaves it unfinished", async () => {
    const huge = world.storeKit.charge(PACK, world.ownerToken);
    huge.purchaseToken = "x".repeat(MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH + 1);
    const normal = world.storeKit.charge(OTHER_PACK, world.ownerToken);

    const stop = listener.startAppStoreTransactionListener(session());
    await settle();

    // Counted at the app's own requests: the server would refuse the body before reading it.
    const posts = world.fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/billing/app-store/transactions"));
    expect(posts).toHaveLength(1);
    expect(world.platform.transactions).toEqual([{ transactionId: normal.transactionId }]);
    expect([...world.storeKit.unfinished.keys()]).toEqual([huge.transactionId]);
    stop();
  });

  it("sends nothing when stopped while StoreKit is still listing unfinished transactions", async () => {
    world.storeKit.charge(PACK, world.ownerToken);
    const listing = deferred<NativePurchase[]>();
    const list = world.storeKit.module.getPendingTransactionsIOS;
    world.storeKit.module.getPendingTransactionsIOS = async () => {
      await listing.promise;
      return list();
    };

    const stop = listener.startAppStoreTransactionListener(session());
    await settle();
    stop();
    listing.resolve([]);
    await settle();

    expect(world.platform.transactions).toEqual([]);
  });
});

describe("Restore spends one request per item it sent", () => {
  it("posts an item the server cannot apply yet once, with no waits, and leaves it for the next launch", async () => {
    const stuck = world.storeKit.charge(PACK, world.ownerToken);
    world.platform.answer(stuck.transactionId, { refuse: "unavailable" });
    world.platform.restoreAnswer = { restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 1 };

    const outcome = await restore.restoreAppStorePurchases(session());

    expect(outcome).toEqual({ kind: "restored", restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 1, notApplied: 0, unclaimed: 0 });
    expect(world.platform.transactions).toEqual([{ transactionId: stuck.transactionId }]);
    expect(waits).toEqual([]);
    expect([...world.storeKit.unfinished.keys()]).toEqual([stuck.transactionId]);
  });

  it("follows up only on the items it sent, a few at a time", async () => {
    const unfinished = Array.from({ length: 22 }, () => world.storeKit.charge(PACK, world.ownerToken));
    world.platform.defaultAnswer = () => "pending";
    world.platform.transactionDelay = () => new Promise((resolve) => setImmediate(resolve));

    await restore.restoreAppStorePurchases(session());

    const sent = unfinished.slice(0, 20).map((item) => item.transactionId);
    expect(world.platform.restores[0]!.transactionIds).toEqual(sent);
    expect(world.platform.transactions.map((posted) => posted.transactionId).sort()).toEqual([...sent].sort());
    expect(world.platform.mostTransactionsAtOnce).toBeLessThanOrEqual(restore.RESTORE_CONFIRMATIONS_AT_ONCE);
  });

  it("asks the server for nothing when StoreKit does not connect", async () => {
    world.storeKit.charge(PLAN, world.ownerToken);
    world.storeKit.module.initConnection = async () => false;
    let isolated!: typeof restore;
    jest.isolateModules(() => { isolated = require("@/lib/app-store/restore") as typeof restore; });

    expect(await isolated.restoreAppStorePurchases(session())).toEqual({ kind: "failed" });
    expect(world.storeKit.syncs).toBe(0);
    expect(world.platform.restores).toEqual([]);
  });

  it("leaves out a transaction too large to send, and restores the rest", async () => {
    const huge = world.storeKit.charge(PACK, world.ownerToken);
    huge.purchaseToken = "x".repeat(MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH + 1);
    const plan = world.storeKit.charge(PLAN, world.ownerToken);
    world.platform.restoreAnswer = { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0 };

    const outcome = await restore.restoreAppStorePurchases(session());

    expect(outcome).toEqual({ kind: "restored", restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 });
    expect(world.platform.restores[0]!.transactionIds).toEqual([plan.transactionId]);
  });
});

describe("a newer server and a shipped build", () => {
  it("finishes a purchase when the server's answer carries a field this build does not know", async () => {
    world.platform.defaultAnswer = () => ({ answer: { status: "credited", balanceUsd: 28.4 } });

    expect(await purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session())).toEqual({ kind: "completed", status: "credited" });
    expect(world.storeKit.unfinished.size).toBe(0);
  });

  it("keeps a purchase unfinished, and asks once, when the server answers a status this build does not know", async () => {
    world.platform.defaultAnswer = () => ({ answer: { status: "queued_for_review" } });

    const outcome = await purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session());

    expect(outcome).toEqual({ kind: "confirming" });
    expect(world.platform.transactions).toHaveLength(1);
    expect(world.storeKit.finished).toEqual([]);
  });

  it("reads intent and Restore answers that carry fields this build does not know", async () => {
    world.platform.intentExtras = { expiresAt: "2026-12-15T12:00:00.000Z" };
    world.storeKit.charge(PLAN, world.ownerToken);
    world.platform.restoreAnswer = { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0, claimedPlans: 1 };

    expect(await purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, session())).toEqual({ kind: "completed", status: "credited" });
    expect(await restore.restoreAppStorePurchases(session())).toEqual({ kind: "restored", restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 });
  });
});
