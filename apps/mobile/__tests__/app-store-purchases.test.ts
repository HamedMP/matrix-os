// StoreKit purchases through expo-iap (spec 2796 E4): the purchase, the launch
// listener and Restore against a fake StoreKit at the native module and a
// fake platform at HTTP. Every case asserts what Apple and the server see.
import { Platform } from "react-native";
import type { MatrixAppStoreOffer } from "@matrix-os/contracts";

import * as listener from "@/lib/app-store/listener";
import * as products from "@/lib/app-store/products";
import * as purchase from "@/lib/app-store/purchase";
import * as restore from "@/lib/app-store/restore";
import * as requests from "@/lib/requests/app-store";
import { createAppStoreWorld, type AppStoreWorld } from "./app-store-test-world";

const app = { listener, products, purchase, restore, requests };

const PLAN = "com.matrixos.mobile.plan.builder.monthly";
const MAX_PLAN = "com.matrixos.mobile.plan.max.monthly";
const PACK = "com.matrixos.mobile.credit.usd10";

let world: AppStoreWorld;
const waits: number[] = [];
const sleep = async (ms: number) => { waits.push(ms); };

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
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

describe("buying a plan or a credit pack", () => {
  it("buys a plan with the owner's token, confirms it with the intent and only then finishes it", async () => {
    const outcome = await app.purchase.purchaseFromAppStore(
      { kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1" },
      { getToken: world.getToken, sleep },
    );

    expect(outcome).toEqual({ kind: "completed", status: "active" });
    expect(world.platform.intents).toEqual([{ kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1", intentId: world.platform.intentId(1) }]);
    expect(world.storeKit.requests).toEqual([{ sku: PLAN, appAccountToken: world.ownerToken, type: "subs" }]);
    const [transaction] = world.platform.transactions;
    expect(world.platform.transactions).toEqual([{ transactionId: transaction!.transactionId, intentId: world.platform.intentId(1) }]);
    expect(world.storeKit.finished).toEqual([{ transactionId: transaction!.transactionId, consumable: false }]);
    expect(world.storeKit.unfinished.size).toBe(0);
  });

  it("finishes a credit pack as a consumable once the server has credited it", async () => {
    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "completed", status: "credited" });
    expect(world.storeKit.requests).toEqual([{ sku: PACK, appAccountToken: world.ownerToken, type: "in-app" }]);
    expect(world.storeKit.finished).toEqual([{ transactionId: world.platform.transactions[0]!.transactionId, consumable: true }]);
  });

  it("sends the subscription's original transaction with a plan change, and none with a first purchase", async () => {
    await app.purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1" }, { getToken: world.getToken, sleep });
    const original = world.platform.transactions[0]!.transactionId;
    // A renewal is now StoreKit's current entitlement; the subscription keeps its original ID.
    const renewal = world.storeKit.charge(PLAN, world.ownerToken);
    await world.storeKit.module.finishTransaction(renewal, false);
    expect(renewal.transactionId).not.toBe(original);

    await app.purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_max", regionSlug: "region_hel1" }, { getToken: world.getToken, sleep });

    expect(world.platform.intents).toEqual([
      { kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1", intentId: world.platform.intentId(1) },
      { kind: "plan", planSlug: "matrix_max", regionSlug: "region_hel1", originalTransactionId: original, intentId: world.platform.intentId(2) },
    ]);
    expect(world.storeKit.requests.map((request) => request.sku)).toEqual([PLAN, MAX_PLAN]);
  });

  it("never asks Apple to charge when the server refuses the intent", async () => {
    world.platform.intentRefusal = "billed_by_app_store";

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_max", regionSlug: "region_hel1" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "refused", code: "billed_by_app_store", charged: false });
    expect(world.storeKit.requests).toEqual([]);
  });

  it("maps a refusal code it does not know to the generic one", async () => {
    world.platform.intentRefusal = "unknown_code";

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_5" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "refused", code: "unknown", charged: false });
  });

  it("reports a cancelled purchase and tells the server nothing", async () => {
    world.storeKit.next = "cancel";

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_5" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "cancelled" });
    expect(world.platform.transactions).toEqual([]);
    expect(world.storeKit.listenerCount("purchase-updated")).toBe(0);
    expect(world.storeKit.listenerCount("purchase-error")).toBe(0);
  });

  it("reports a StoreKit failure that proves nothing was bought as failed, with nothing posted", async () => {
    world.storeKit.next = "fail";
    world.storeKit.failCode = "item-unavailable";

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_5" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "failed" });
    expect(world.platform.transactions).toEqual([]);
  });

  it("reports Ask to Buy as awaiting approval, and the launch listener confirms the purchase with its intent once approved", async () => {
    world.storeKit.next = "ask_to_buy";
    const stop = app.listener.startAppStoreTransactionListener({ getToken: world.getToken, sleep });
    await settle();

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1" }, { getToken: world.getToken, sleep });
    expect(outcome).toEqual({ kind: "awaiting_approval" });
    expect(world.platform.transactions).toEqual([]);

    const approved = world.storeKit.approve();
    await settle();

    // The intent names the region the owner chose; it is not dropped while Apple waits.
    expect(world.platform.transactions).toEqual([{ transactionId: approved.transactionId, intentId: world.platform.intentId(1) }]);
    expect(world.storeKit.finished).toEqual([{ transactionId: approved.transactionId, consumable: false }]);
    stop();
  });

  it("stops waiting when StoreKit returns no purchase and sends no event, and the listener confirms it later with its intent", async () => {
    world.storeKit.next = "no_result";
    const stop = app.listener.startAppStoreTransactionListener({ getToken: world.getToken, sleep });
    await settle();

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_10" }, { getToken: world.getToken, sleep });
    expect(outcome).toEqual({ kind: "awaiting_approval" });
    expect(waits).toEqual([10_000]);
    expect(world.storeKit.listenerCount("purchase-error")).toBe(0);

    const approved = world.storeKit.approve();
    await settle();
    expect(world.platform.transactions).toEqual([{ transactionId: approved.transactionId, intentId: world.platform.intentId(1) }]);
    stop();
  });

  it("retries while the server is unreachable, then confirms and finishes", async () => {
    let posted = 0;
    world.platform.defaultAnswer = () => (posted++ < 2 ? "network_down" : "active");

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_starter", regionSlug: "region_hel1" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "completed", status: "active" });
    expect(world.platform.transactions).toHaveLength(3);
    expect(waits).toEqual([1_000, 2_000]);
    expect(world.storeKit.unfinished.size).toBe(0);
  });

  it("keeps a charged purchase unfinished when the server stays down, for StoreKit to redeliver", async () => {
    world.platform.defaultAnswer = () => ({ refuse: "unavailable" });

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_25" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "confirming" });
    expect(world.platform.transactions).toHaveLength(5);
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(world.storeKit.finished).toEqual([]);
    expect(world.storeKit.unfinished.size).toBe(1);
  });

  it.each([
    ["unclaimed", { kind: "needs_restore" }],
    ["pending", { kind: "confirming" }],
  ] as const)("leaves a purchase the server answers %s unfinished", async (answer, expected) => {
    world.platform.defaultAnswer = () => answer;

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_5" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual(expected);
    expect(world.storeKit.finished).toEqual([]);
    expect(world.platform.transactions).toHaveLength(1);
  });

  it("does not keep retrying when the server limits requests, and leaves the purchase for the next launch", async () => {
    world.platform.defaultAnswer = () => ({ refuse: "rate_limited" });

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_5" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "confirming" });
    expect(world.platform.transactions).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(world.storeKit.finished).toEqual([]);
  });

  it("leaves a purchase the server refuses unfinished, says Apple charged, and does not retry it", async () => {
    world.platform.defaultAnswer = () => ({ refuse: "linked_to_another_account" });

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_5" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "refused", code: "linked_to_another_account", charged: true });
    expect(world.platform.transactions).toHaveLength(1);
    expect(world.storeKit.finished).toEqual([]);
  });

  it("posts a purchase once, with its intent, while the launch listener hears it too", async () => {
    const stop = app.listener.startAppStoreTransactionListener({ getToken: world.getToken, sleep });
    await settle();

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1" }, { getToken: world.getToken, sleep });
    await settle();

    expect(outcome).toEqual({ kind: "completed", status: "active" });
    expect(world.platform.transactions).toEqual([{ transactionId: expect.any(String), intentId: world.platform.intentId(1) }]);
    expect(world.storeKit.finished).toHaveLength(1);
    stop();
  });

  it("does nothing outside iOS", async () => {
    jest.replaceProperty(Platform, "OS", "android");

    const outcome = await app.purchase.purchaseFromAppStore({ kind: "credit", pack: "usd_5" }, { getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "unavailable" });
    expect(world.platform.intents).toEqual([]);
    expect(world.storeKit.requests).toEqual([]);
  });
});

describe("the launch listener", () => {
  it("posts every unfinished transaction at launch and finishes the confirmed ones", async () => {
    const renewal = world.storeKit.charge(PLAN, world.ownerToken);
    const pack = world.storeKit.charge(PACK, world.ownerToken);
    const outsideApp = world.storeKit.boughtOutsideApp("com.matrixos.mobile.credit.usd5");
    world.platform.answer(outsideApp.transactionId, "unclaimed");

    const stop = app.listener.startAppStoreTransactionListener({ getToken: world.getToken, sleep });
    await settle();

    expect(world.platform.transactions.map((posted) => posted.transactionId).sort())
      .toEqual([renewal.transactionId, pack.transactionId, outsideApp.transactionId].sort());
    expect(world.storeKit.finished).toEqual(expect.arrayContaining([
      { transactionId: renewal.transactionId, consumable: false },
      { transactionId: pack.transactionId, consumable: true },
    ]));
    // A purchase without our token waits for the owner to tap Restore.
    expect([...world.storeKit.unfinished.keys()]).toEqual([outsideApp.transactionId]);
    stop();
  });

  it("confirms what StoreKit delivers later, such as a renewal, and stops listening when stopped", async () => {
    const stop = app.listener.startAppStoreTransactionListener({ getToken: world.getToken, sleep });
    await settle();
    const renewal = world.storeKit.charge(PLAN, world.ownerToken);
    world.storeKit.deliver(renewal);
    await settle();

    expect(world.platform.transactions).toEqual([{ transactionId: renewal.transactionId }]);
    expect(world.storeKit.finished).toEqual([{ transactionId: renewal.transactionId, consumable: false }]);

    stop();
    expect(world.storeKit.listenerCount("purchase-updated")).toBe(0);
    world.storeKit.deliver(world.storeKit.charge(PLAN, world.ownerToken));
    await settle();
    expect(world.platform.transactions).toHaveLength(1);
  });

  it("does nothing outside iOS", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    world.storeKit.charge(PLAN, world.ownerToken);

    const stop = app.listener.startAppStoreTransactionListener({ getToken: world.getToken, sleep });
    await settle();

    expect(world.platform.transactions).toEqual([]);
    expect(world.storeKit.listenerCount("purchase-updated")).toBe(0);
    stop();
  });
});

describe("Restore", () => {
  it("sends current entitlements and unfinished transactions once each, then finishes what it claimed", async () => {
    const plan = world.storeKit.charge(PLAN, world.ownerToken);
    await world.storeKit.module.finishTransaction(plan, false);
    world.storeKit.finished.length = 0;
    const outsideApp = world.storeKit.boughtOutsideApp(PACK);
    const stuck = world.storeKit.charge("com.matrixos.mobile.credit.usd5", world.ownerToken);
    world.platform.restoreAnswer = { restored: 2, linkedElsewhere: 0, nothingFound: 0, pending: 1 };
    world.platform.claimOnRestore.add(outsideApp.transactionId);
    world.platform.answer(stuck.transactionId, { refuse: "unavailable" });

    const outcome = await app.restore.restoreAppStorePurchases({ getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "restored", restored: 2, linkedElsewhere: 0, nothingFound: 0, pending: 1, notApplied: 0, unclaimed: 0 });
    expect(world.storeKit.syncs).toBe(1);
    expect(world.platform.restores).toHaveLength(1);
    expect(world.platform.restores[0]!.transactionIds.sort()).toEqual([plan.transactionId, outsideApp.transactionId, stuck.transactionId].sort());
    // The claimed pack is finished; the one the server could not apply yet waits for the next launch.
    expect(world.storeKit.finished).toEqual([{ transactionId: outsideApp.transactionId, consumable: true }]);
    expect([...world.storeKit.unfinished.keys()]).toEqual([stuck.transactionId]);
  });

  it("sends a plan StoreKit lists as both unfinished and current only once, and finishes it", async () => {
    const plan = world.storeKit.charge(PLAN, world.ownerToken);
    world.platform.restoreAnswer = { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0 };

    await app.restore.restoreAppStorePurchases({ getToken: world.getToken, sleep });

    expect(world.platform.restores[0]!.transactionIds).toEqual([plan.transactionId]);
    expect(world.storeKit.finished).toEqual([{ transactionId: plan.transactionId, consumable: false }]);
  });

  it("sends at most 20 transactions, unfinished ones first", async () => {
    const unfinished = Array.from({ length: 22 }, () => world.storeKit.charge(PACK, world.ownerToken));
    const plan = world.storeKit.charge(PLAN, world.ownerToken);
    await world.storeKit.module.finishTransaction(plan, false);
    world.platform.defaultAnswer = () => "pending";

    await app.restore.restoreAppStorePurchases({ getToken: world.getToken, sleep });

    expect(world.platform.restores[0]!.transactionIds).toEqual(unfinished.slice(0, 20).map((purchase) => purchase.transactionId));
  });

  it("still restores what is on the phone when the App Store sign-in is dismissed", async () => {
    world.storeKit.module.syncIOS = async () => { throw new Error("OPENIAP_ERROR_JSON:{\"code\":\"user-cancelled\",\"message\":\"Cancelled\"}"); };
    const plan = world.storeKit.charge(PLAN, world.ownerToken);
    world.platform.restoreAnswer = { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0 };

    const outcome = await app.restore.restoreAppStorePurchases({ getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "restored", restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 });
    expect(world.platform.restores[0]!.transactionIds).toEqual([plan.transactionId]);
  });

  it("reports nothing found without calling the server when StoreKit holds nothing", async () => {
    const outcome = await app.restore.restoreAppStorePurchases({ getToken: world.getToken, sleep });

    expect(outcome).toEqual({ kind: "restored", restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 });
    expect(world.platform.restores).toEqual([]);
  });

  it("does nothing outside iOS", async () => {
    jest.replaceProperty(Platform, "OS", "android");

    expect(await app.restore.restoreAppStorePurchases({ getToken: world.getToken, sleep })).toEqual({ kind: "unavailable" });
    expect(world.storeKit.syncs).toBe(0);
  });
});

describe("prices", () => {
  const offer = (): MatrixAppStoreOffer => ({
    plans: [
      { planSlug: "matrix_starter", productId: "com.matrixos.mobile.plan.starter.monthly", machines: [{ regionSlug: "region_hel1", vcpus: 2, memoryGb: 4, diskGb: 80 }] },
      { planSlug: "matrix_builder", productId: PLAN, machines: [{ regionSlug: "region_hel1", vcpus: 4, memoryGb: 8, diskGb: 160 }] },
    ],
    creditPacks: [{ pack: "usd_10", productId: PACK }],
  });

  it("shows StoreKit's localized price for each plan and pack the server sells", async () => {
    const products = await app.products.loadAppStoreProducts(offer());

    expect(products).toEqual({
      plans: [
        { planSlug: "matrix_starter", productId: "com.matrixos.mobile.plan.starter.monthly", displayPrice: "$19.99", machines: offer().plans[0]!.machines },
        { planSlug: "matrix_builder", productId: PLAN, displayPrice: "$49.99", machines: offer().plans[1]!.machines },
      ],
      creditPacks: [{ pack: "usd_10", productId: PACK, displayPrice: "$10.00" }],
    });
  });

  it("leaves out a product StoreKit does not return", async () => {
    world.storeKit.prices.delete(PLAN);

    const products = await app.products.loadAppStoreProducts(offer());

    expect(products.plans.map((plan) => plan.productId)).toEqual(["com.matrixos.mobile.plan.starter.monthly"]);
  });

  it("offers nothing outside iOS", async () => {
    jest.replaceProperty(Platform, "OS", "android");

    expect(await app.products.loadAppStoreProducts(offer())).toEqual({ plans: [], creditPacks: [] });
  });
});

describe("Android, where expo-iap is not linked", () => {
  it("loads the purchase code and starts the listener without the native module", () => {
    const modules = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo.modules;
    const linked = modules.ExpoIap;
    delete modules.ExpoIap;
    try {
      jest.isolateModules(() => {
        const { Platform: IsolatedPlatform } = require("react-native") as typeof import("react-native");
        jest.replaceProperty(IsolatedPlatform, "OS", "android");
        const isolatedListener = require("@/lib/app-store/listener") as typeof import("@/lib/app-store/listener");
        require("@/lib/app-store/purchase");
        require("@/lib/app-store/restore");
        require("@/lib/app-store/products");
        const stop = isolatedListener.startAppStoreTransactionListener({ getToken: world.getToken, sleep });
        stop();
      });
    } finally {
      modules.ExpoIap = linked;
    }
    expect(world.fetchMock).not.toHaveBeenCalled();
  });
});

describe("billing status for purchases", () => {
  it("asks for status v2 and reads whether the app may sell", async () => {
    const status = await app.requests.fetchAppStoreBillingStatus(world.getToken);

    expect(status.canPurchaseInApp).toBe(true);
    expect(status.appStoreOffer?.plans).toHaveLength(3);
    expect(world.platform.statusQueries[0]!.get("entitlementSourceVersion")).toBe("2");
    expect(world.platform.statusQueries[0]!.get("runtimeSlot")).toBe("primary");
  });
});
