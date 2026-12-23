// A plan purchase holds the account's one outstanding plan intent (spec 2796,
// double-billing guards). The device keeps that intent per Matrix account
// until its purchase ends, gives it back only when StoreKit proves nothing was
// bought, names it when it buys again, and sends it with a purchase Apple
// approves later, after a restart too: a sheet still open when the app closed
// stays held. Restore asks before it links a purchase with no account, links
// it only to the account it named, and reports a charge it could not apply.
// StoreKit is faked at the native module and the platform at HTTP.
import * as SecureStore from "expo-secure-store";

import { giveBackUnbought, KEPT_INTENT_LIFETIME_MS, readKeptPlanIntent, readKeptPlanIntents } from "@/lib/app-store/kept-intent";
import * as listener from "@/lib/app-store/listener";
import { afterPurchase, afterRestore } from "@/lib/app-store/paywall";
import * as purchase from "@/lib/app-store/purchase";
import * as restore from "@/lib/app-store/restore";
import type { AppStoreSession } from "@/lib/app-store/storekit";
import { createAppStoreWorld, sessionToken, type AppStoreWorld } from "./app-store-test-world";

const PLAN = "com.matrixos.mobile.plan.builder.monthly";
const PACK = "com.matrixos.mobile.credit.usd10";
const BUILDER = { kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hel1" } as const;
const STARTER = { kind: "plan", planSlug: "matrix_starter", regionSlug: "region_hel1" } as const;
const MAX = { kind: "plan", planSlug: "matrix_max", regionSlug: "region_hel1" } as const;

let world: AppStoreWorld;
const stops: Array<() => void> = [];

function session(userId = "user_a"): AppStoreSession {
  return { getToken: async () => sessionToken(userId), sleep: async () => undefined, account: () => ({ userId, email: "owner@example.com" }) };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 30; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** The app after a restart: nothing in memory, the same keychain, StoreKit and server. */
function relaunched(): typeof listener {
  let fresh!: typeof listener;
  jest.isolateModules(() => {
    world.useKeychain(require("expo-secure-store") as typeof SecureStore);
    fresh = require("@/lib/app-store/listener") as typeof listener;
  });
  return fresh;
}

async function launch(app: typeof listener, as = session()): Promise<void> {
  stops.push(app.startAppStoreTransactionListener(as));
  await settle();
}

/** A purchase whose sheet is still open when the app is closed: StoreKit never answers it. */
async function closedDuringSheet(as = session()): Promise<void> {
  world.storeKit.respond = () => new Promise(() => undefined);
  let app!: typeof purchase;
  jest.isolateModules(() => {
    world.useKeychain(require("expo-secure-store") as typeof SecureStore);
    app = require("@/lib/app-store/purchase") as typeof purchase;
  });
  void app.purchaseFromAppStore(BUILDER, as);
  await settle();
  world.storeKit.respond = null;
  // The app is closed: StoreKit no longer calls into it.
  world.storeKit.listeners.clear();
}

/** The `n`th intent the platform received; the app makes the ids. */
const intent = (n: number) => world.platform.intentId(n);

/** The plan intent this device names next, which keeps 6.1's free plan off. */
const held = async (as = session()) => (await readKeptPlanIntent(as))?.intentId ?? null;

beforeEach(() => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  world = createAppStoreWorld();
});

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await settle();
  world.dispose();
  jest.restoreAllMocks();
});

describe("the plan intent a purchase holds", () => {
  it("is kept for this account while Apple's answer is pending, and the next purchase from this device names it", async () => {
    world.storeKit.next = "ask_to_buy";
    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "awaiting_approval" });

    world.storeKit.next = "buy";
    await purchase.purchaseFromAppStore(STARTER, session());

    expect(world.platform.intents[0]).not.toHaveProperty("replacesIntentId");
    expect(world.platform.intents[1]).toMatchObject({ planSlug: "matrix_starter", replacesIntentId: intent(1) });
    expect(world.platform.releases).toEqual([]);
  });

  it("is kept for the account that bought, not for another account on this phone", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session("user_a"));

    world.storeKit.next = "buy";
    await purchase.purchaseFromAppStore(STARTER, session("user_b"));

    expect(world.platform.intents[1]).not.toHaveProperty("replacesIntentId");
  });

  it("is given back when the owner cancels Apple's sheet", async () => {
    world.storeKit.next = "cancel";
    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "cancelled" });

    expect(world.platform.releases).toEqual([intent(1)]);
    expect(world.keychain.size).toBe(0);
  });

  it.each([
    ["an item Apple won't sell", "item-unavailable", "failed"],
    ["a network error, which can't tell", "network-error", "unclear"],
    ["an error StoreKit can't name", "unknown", "unclear"],
  ] as const)("is given back after %s only when StoreKit proves nothing was bought", async (_, code, kind) => {
    world.storeKit.next = "fail";
    world.storeKit.failCode = code;
    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind });

    const givenBack = kind === "failed";
    expect(world.platform.releases).toEqual(givenBack ? [intent(1)] : []);
    expect(world.keychain.size).toBe(givenBack ? 0 : 1);
  });

  it("is given back for a plan change Apple applies at the next renewal", async () => {
    await purchase.purchaseFromAppStore(BUILDER, session());
    const [current] = [...world.storeKit.entitlements.values()];
    world.storeKit.respond = () => [current];

    expect(await purchase.purchaseFromAppStore(STARTER, session())).toEqual({ kind: "scheduled" });

    expect(world.platform.releases).toEqual([intent(2)]);
    expect(world.keychain.size).toBe(0);
  });

  it("is forgotten once its purchase is applied, so the next purchase names nothing", async () => {
    await purchase.purchaseFromAppStore(BUILDER, session());
    await purchase.purchaseFromAppStore(STARTER, session());

    expect(world.platform.intents[1]).not.toHaveProperty("replacesIntentId");
    expect(world.keychain.size).toBe(0);
  });

  it("is given back by the next purchase when giving it back got no answer", async () => {
    world.platform.releaseAnswer = "network_down";
    world.storeKit.next = "cancel";
    await purchase.purchaseFromAppStore(BUILDER, session());

    world.storeKit.next = "buy";
    await purchase.purchaseFromAppStore(BUILDER, session());

    expect(world.platform.intents[1]).toMatchObject({ notBoughtIntentIds: [intent(1)] });
    expect(world.platform.intents[1]).not.toHaveProperty("replacesIntentId");
  });
});

describe("a purchase that replaced one still waiting for Apple", () => {
  it("leaves the first held when it ends with nothing bought, so Free stays off, and Apple's later approval goes with the first", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());
    world.storeKit.next = "cancel";
    expect(await purchase.purchaseFromAppStore(STARTER, session())).toEqual({ kind: "cancelled" });

    expect(world.platform.releases).toEqual([intent(2)]);
    expect(await held()).toBe(intent(1));
    await purchase.purchaseFromAppStore(MAX, session());
    expect(world.platform.intents[2]).toMatchObject({ replacesIntentId: intent(1) });

    await launch(relaunched());
    expect(world.platform.releases).toEqual([intent(2), intent(3)]);
    world.storeKit.approve();
    await settle();

    expect(world.platform.transactions).toEqual([{ transactionId: expect.any(String), intentId: intent(1) }]);
    expect(await held()).toBeNull();
  });

  it("passes over a replacement StoreKit proved was not bought when giving it back got no answer", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());
    world.platform.releaseAnswer = "network_down";
    world.storeKit.next = "cancel";
    await purchase.purchaseFromAppStore(STARTER, session());
    expect(await held()).toBe(intent(2));

    world.platform.releaseAnswer = "released";
    await purchase.purchaseFromAppStore(MAX, session());

    expect(world.platform.intents[2]).toMatchObject({ replacesIntentId: intent(1), notBoughtIntentIds: [intent(2)] });
    expect(world.platform.releases).toEqual([intent(3)]);
    expect(await held()).toBe(intent(1));
  });

  it("gives that replacement back at the next launch and holds the first again", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());
    world.platform.releaseAnswer = "network_down";
    world.storeKit.next = "cancel";
    await purchase.purchaseFromAppStore(STARTER, session());

    world.platform.releaseAnswer = "released";
    await launch(relaunched());

    expect(world.platform.releases).toEqual([intent(2)]);
    expect(await held()).toBe(intent(1));
    world.storeKit.approve();
    await settle();
    expect(world.platform.transactions).toEqual([{ transactionId: expect.any(String), intentId: intent(1) }]);
  });

  it("goes on when the platform gave the replacement back but the answer was lost", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());
    world.platform.releaseAnswer = "lost";
    world.storeKit.next = "cancel";
    await purchase.purchaseFromAppStore(STARTER, session());

    world.platform.releaseAnswer = "released";
    await purchase.purchaseFromAppStore(MAX, session());

    expect(world.platform.intents[2]).toMatchObject({ replacesIntentId: intent(1), notBoughtIntentIds: [intent(2)] });
    expect(await held()).toBe(intent(1));
  });

  it("holds the first again when Apple charged the replacement and the platform could not apply it", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());
    world.storeKit.next = "buy";
    world.platform.defaultAnswer = () => ({ refuse: "billed_elsewhere" });

    expect(await purchase.purchaseFromAppStore(STARTER, session())).toEqual({ kind: "refused", code: "billed_elsewhere", charged: true });

    expect(await held()).toBe(intent(1));
  });
});

describe("a purchase start whose answer never came", () => {
  /** The platform reserves the intent, then the network goes: neither the answer nor a give-back gets through. */
  function networkLostAfterStart() {
    world.platform.intentAnswer = "lost";
    world.platform.releaseAnswer = "network_down";
  }
  function networkBack() {
    world.platform.intentAnswer = "ok";
    world.platform.releaseAnswer = "released";
  }

  it("gives the first start back at once when only its answer was lost", async () => {
    world.platform.intentAnswer = "lost";
    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "refused", code: "unavailable", charged: false });

    expect(world.storeKit.requests).toEqual([]);
    expect(world.platform.releases).toEqual([intent(1)]);
    expect(await held()).toBeNull();
  });

  it("lets the next purchase through after the first start's answer was lost, giving that one back", async () => {
    networkLostAfterStart();
    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "refused", code: "unavailable", charged: false });
    expect(world.storeKit.requests).toEqual([]);
    expect(await held()).toBe(intent(1));

    networkBack();
    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "completed", status: "active" });

    expect(world.platform.intents[1]).toMatchObject({ intentId: intent(2), notBoughtIntentIds: [intent(1)] });
    expect(world.platform.intents[1]).not.toHaveProperty("replacesIntentId");
    expect(world.platform.ledger.get(intent(1))?.status).toBe("released");
    expect(await held()).toBeNull();
  });

  it("keeps a held purchase underneath when a later start's answer is lost", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());
    networkLostAfterStart();
    await purchase.purchaseFromAppStore(STARTER, session());

    networkBack();
    world.storeKit.next = "cancel";
    await purchase.purchaseFromAppStore(MAX, session());

    expect(world.platform.intents[2]).toMatchObject({ replacesIntentId: intent(1), notBoughtIntentIds: [intent(2)] });
    expect(world.platform.releases).toEqual([intent(3)]);
    expect(await held()).toBe(intent(1));
  });

  it("names an intent the platform never received among those given back, over a held purchase", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());
    world.platform.intentAnswer = "network_down";
    world.platform.releaseAnswer = "network_down";
    await purchase.purchaseFromAppStore(STARTER, session());
    const unsent = await held();
    expect(unsent).not.toBe(intent(1));

    networkBack();
    world.storeKit.next = "cancel";
    await purchase.purchaseFromAppStore(MAX, session());

    expect(world.platform.intents[1]).toMatchObject({ replacesIntentId: intent(1), notBoughtIntentIds: [unsent] });
    expect(await held()).toBe(intent(1));
  });

  it("keeps a purchase that started while an older give-back waited for its answer", async () => {
    networkLostAfterStart();
    await purchase.purchaseFromAppStore(BUILDER, session());
    networkBack();
    let answer!: () => void;
    world.platform.releaseDelay = new Promise((resolve) => { answer = resolve; });
    const givingBack = giveBackUnbought(session());
    await settle();

    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(STARTER, session());
    answer();

    expect(await givingBack).toMatchObject({ intentId: intent(2) });
    expect(await held()).toBe(intent(2));
  });

  it("keeps nothing for a start the platform refused, and gives nothing back", async () => {
    world.platform.intentRefusal = "purchase_in_progress";

    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "refused", code: "purchase_in_progress", charged: false });

    expect(world.platform.releases).toEqual([]);
    expect(await held()).toBeNull();
  });

  it("opens no purchase sheet when this device can't keep the intent first", async () => {
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("keychain unavailable"));

    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "failed" });

    expect(world.platform.intents).toEqual([]);
    expect(world.storeKit.requests).toEqual([]);
  });
});

/** An answer the test lets through when it chooses. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

describe("a start still waiting for its answer", () => {
  it("is never given back by the launch's give-back, which answers meanwhile", async () => {
    world.platform.releaseAnswer = "network_down";
    world.storeKit.next = "cancel";
    await purchase.purchaseFromAppStore(BUILDER, session());
    world.platform.releaseAnswer = "released";
    const leftover = gate();
    world.platform.releaseDelay = leftover.wait;
    await launch(listener); // this launch gives the cancelled intent back; the answer waits

    const start = gate();
    world.platform.intentDelay = start.wait;
    let atSheet: string | undefined;
    world.storeKit.onSheet = () => { atSheet = world.platform.ledger.get(intent(2))?.status; };
    world.storeKit.next = "ask_to_buy";
    const buying = purchase.purchaseFromAppStore(STARTER, session());
    await settle();
    leftover.open();
    await settle();
    start.open();

    expect(await buying).toEqual({ kind: "awaiting_approval" });
    expect(atSheet).toBe("open");
    expect(world.platform.releases).toEqual([intent(1)]);
    expect(await held()).toBe(intent(2));
  });

  it("is given back at the next launch when the app closed before the answer", async () => {
    world.platform.intentDelay = new Promise(() => undefined);
    let app!: typeof purchase;
    jest.isolateModules(() => {
      world.useKeychain(require("expo-secure-store") as typeof SecureStore);
      app = require("@/lib/app-store/purchase") as typeof purchase;
    });
    void app.purchaseFromAppStore(BUILDER, session());
    await settle();
    world.platform.intentDelay = null;

    await launch(relaunched());

    expect(world.platform.releases).toEqual([intent(1)]);
    expect(world.platform.ledger.get(intent(1))?.status).toBe("released");
    expect(await held()).toBeNull();
  });
});

describe("a start that reaches the platform after the app stopped waiting", () => {
  /** The start times out on the app, its give-back finds nothing, then the start arrives. */
  async function lateStart(): Promise<string> {
    world.platform.intentAnswer = "late";
    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "refused", code: "unavailable", charged: false });
    world.platform.intentAnswer = "ok";
    const [late] = await readKeptPlanIntents(session());
    world.platform.arriveLate();
    return late!.intentId;
  }

  it("is kept without turning Free off, and the next purchase gives it back", async () => {
    const late = await lateStart();
    expect(world.platform.releases).toEqual([late]);
    expect(await readKeptPlanIntents(session())).toEqual([expect.objectContaining({ intentId: late, state: "unseen" })]);
    expect(await held()).toBeNull();

    expect(await purchase.purchaseFromAppStore(STARTER, session())).toEqual({ kind: "completed", status: "active" });

    expect(world.platform.intents.at(-1)).toMatchObject({ notBoughtIntentIds: [late] });
    expect(world.platform.ledger.get(late)?.status).toBe("released");
    expect(await readKeptPlanIntents(session())).toEqual([]);
  });

  it("is given back again by 6.1 or the next launch, at most every ten minutes", async () => {
    const start = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(start);
    const late = await lateStart();

    expect(await giveBackUnbought(session())).toBeNull();
    expect(world.platform.releases).toEqual([late]);

    clock.mockReturnValue(start + 10 * 60 * 1000);
    world.platform.releaseAnswer = "network_down";
    expect(await giveBackUnbought(session())).toBeNull(); // no answer: still kept, Free still on
    expect(await readKeptPlanIntents(session())).toEqual([expect.objectContaining({ intentId: late, state: "unseen" })]);

    clock.mockReturnValue(start + 20 * 60 * 1000);
    world.platform.releaseAnswer = "released";
    await launch(relaunched());

    expect(world.platform.releases).toEqual([late, late]);
    expect(world.platform.ledger.get(late)?.status).toBe("released");
    expect(await readKeptPlanIntents(session())).toEqual([]);
  });
});

describe("what the device holds after the platform answered a charge", () => {
  it("holds nothing after a charge the platform refused, as the platform holds nothing", async () => {
    world.platform.defaultAnswer = () => ({ refuse: "billed_elsewhere" });
    await purchase.purchaseFromAppStore(BUILDER, session());

    expect(await held()).toBeNull();
    expect(world.platform.ledger.get(intent(1))?.status).toBe("refused");
  });

  it("keeps holding a charge that waits for Restore, as the platform still holds it", async () => {
    world.platform.defaultAnswer = () => "unclaimed";
    expect(await purchase.purchaseFromAppStore(BUILDER, session())).toEqual({ kind: "needs_restore" });

    await launch(relaunched());

    expect(await held()).toBe(intent(1));
    expect(world.platform.releases).toEqual([]);
  });
});

describe("a purchase Apple finishes later", () => {
  it("is sent with its intent when Apple approves it after a restart, and the intent is then forgotten", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());

    await launch(relaunched());
    world.storeKit.approve();
    await settle();

    expect(world.platform.transactions).toEqual([{ transactionId: expect.any(String), intentId: intent(1) }]);
    expect(world.platform.releases).toEqual([]);
    expect(world.keychain.size).toBe(0);
  });

  it("is sent with its intent when Apple approves it while the app is still open", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());

    await launch(listener);
    world.storeKit.approve();
    await settle();

    expect(world.platform.transactions).toEqual([{ transactionId: expect.any(String), intentId: intent(1) }]);
  });
});

describe("the next launch", () => {
  it("keeps the intent of a sheet still open when the app closed, though StoreKit holds nothing unfinished, so Free stays off", async () => {
    await closedDuringSheet();
    expect(await held()).toBe(intent(1));

    await launch(relaunched());

    expect(world.platform.releases).toEqual([]);
    expect(world.platform.ledger.get(intent(1))?.status).toBe("open");
    expect(await held()).toBe(intent(1));
  });

  it("sends that sheet's purchase with its intent when Apple approves it after the relaunch, then forgets the intent", async () => {
    await closedDuringSheet();
    await launch(relaunched());

    world.storeKit.deliver(world.storeKit.charge(PLAN, world.ownerToken));
    await settle();

    expect(world.platform.transactions).toEqual([{ transactionId: expect.any(String), intentId: intent(1) }]);
    expect(world.platform.releases).toEqual([]);
    expect(await held()).toBeNull();
  });

  it("lets the same phone buy a plan while that intent waits, naming it", async () => {
    await closedDuringSheet();
    await launch(relaunched());

    world.storeKit.next = "buy";
    expect(await purchase.purchaseFromAppStore(STARTER, session())).toMatchObject({ kind: "completed" });

    expect(world.platform.intents[1]).toMatchObject({ planSlug: "matrix_starter", replacesIntentId: intent(1) });
    expect(world.platform.releases).toEqual([]);
  });

  it("lets that intent lapse after its day, as the platform's hold does", async () => {
    await closedDuringSheet();
    await launch(relaunched());

    expect(await readKeptPlanIntent(session(), Date.now() + KEPT_INTENT_LIFETIME_MS)).toBeNull();
  });

  it.each([
    ["the sheet ended with no answer", () => { world.storeKit.next = "no_result"; }],
    ["a network error", () => { world.storeKit.next = "fail"; world.storeKit.failCode = "network-error"; }],
  ])("keeps the intent when %s, since Apple may still deliver its purchase", async (_, arrange) => {
    arrange();
    await purchase.purchaseFromAppStore(BUILDER, session());

    await launch(relaunched());

    expect(world.platform.releases).toEqual([]);
    expect(await held()).toBe(intent(1));
  });

  it("keeps an intent StoreKit said waits for approval", async () => {
    world.storeKit.next = "ask_to_buy";
    await purchase.purchaseFromAppStore(BUILDER, session());

    await launch(relaunched());

    expect(world.platform.releases).toEqual([]);
    expect(world.keychain.size).toBe(1);
  });

  it("keeps an intent while StoreKit holds an unfinished purchase", async () => {
    await closedDuringSheet();
    world.storeKit.charge(PACK, world.ownerToken);

    await launch(relaunched());

    expect(world.platform.releases).toEqual([]);
  });

  it("gives back nothing of another account's", async () => {
    await closedDuringSheet(session("user_a"));

    await launch(relaunched(), session("user_b"));

    expect(world.platform.releases).toEqual([]);
  });
});

describe("Restore", () => {
  /** Restore's answer as the server sends it: every count. */
  const counts = (some: Record<string, number>) => ({ restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0, ...some });
  const unclaimedUntilAgreed = (claim: boolean) => counts(claim ? { restored: 1 } : { unclaimed: 1 });

  it("asks before it links a purchase with no account, and a no sends nothing more", async () => {
    const bought = world.storeKit.boughtOutsideApp(PLAN);
    world.platform.answer(bought.transactionId, "unclaimed");
    world.platform.restoreAnswer = unclaimedUntilAgreed;
    const confirmClaim = jest.fn(async () => false);

    const outcome = await restore.restoreAppStorePurchases(session(), { confirmClaim });

    expect(confirmClaim).toHaveBeenCalledTimes(1);
    expect(world.platform.restores).toEqual([{ transactionIds: [bought.transactionId] }]);
    expect(outcome).toMatchObject({ kind: "restored", restored: 0, unclaimed: 1 });
    expect(world.storeKit.finished).toEqual([]);
  });

  it("sends Restore again with consent after a yes, with a token for the account it named", async () => {
    const bought = world.storeKit.boughtOutsideApp(PLAN);
    world.platform.restoreAnswer = unclaimedUntilAgreed;
    const confirmClaim = jest.fn(async () => true);

    const outcome = await restore.restoreAppStorePurchases(session(), { confirmClaim });

    expect(confirmClaim).toHaveBeenCalledWith({ userId: "user_a", email: "owner@example.com" });
    expect(world.platform.restores).toEqual([
      { transactionIds: [bought.transactionId] },
      { transactionIds: [bought.transactionId], claim: true },
    ]);
    expect(world.platform.restoreAuthorizations[1]).toBe(`Bearer ${sessionToken("user_a")}`);
    expect(outcome).toMatchObject({ kind: "restored", restored: 1, unclaimed: 0 });
  });

  it("reads the account from a Clerk token without base64 padding, where atob wants it", async () => {
    // Clerk's base64url has no padding; an atob as strict as the spec allows still needs it.
    jest.spyOn(global, "atob").mockImplementation((data: string) => {
      if (data.length % 4 !== 0) throw new DOMException("The string to be decoded is not correctly encoded.", "InvalidCharacterError");
      return Buffer.from(data, "base64").toString("binary");
    });
    const bought = world.storeKit.boughtOutsideApp(PLAN);
    world.platform.restoreAnswer = unclaimedUntilAgreed;
    expect(sessionToken("user_a").split(".")[1]!.length % 4).not.toBe(0);

    await restore.restoreAppStorePurchases(session(), { confirmClaim: async () => true });

    expect(world.platform.restores).toEqual([
      { transactionIds: [bought.transactionId] },
      { transactionIds: [bought.transactionId], claim: true },
    ]);
  });

  describe("links nothing after a yes, and says Restore didn't go through,", () => {
    /** A phone whose signed-in account can change while Restore runs. */
    function switchable(): { session: AppStoreSession; signIn: (userId: string | null) => void } {
      let current: string | null = "user_a";
      return {
        session: {
          getToken: async () => (current ? sessionToken(current) : null),
          sleep: async () => undefined,
          account: () => (current ? { userId: current, email: `${current}@example.com` } : null),
        },
        signIn: (userId) => { current = userId; },
      };
    }

    it.each([
      ["the signed-in account changed while the question was open", (phone: ReturnType<typeof switchable>) => ({
        confirmClaim: async () => { phone.signIn("user_b"); return true; },
      })],
      ["the account changed while the token was fetched", (phone: ReturnType<typeof switchable>) => {
        let asked = false;
        const fetchToken = phone.session.getToken as () => Promise<string | null>;
        phone.session.getToken = async () => {
          if (asked) phone.signIn("user_b");
          return fetchToken();
        };
        return { confirmClaim: async () => { asked = true; return true; } };
      }],
      ["the token names another account than the one signed in", (phone: ReturnType<typeof switchable>) => {
        phone.session.getToken = async () => sessionToken("user_b");
        return { confirmClaim: async () => true };
      }],
      ["the account was signed out while the question was open", (phone: ReturnType<typeof switchable>) => ({
        confirmClaim: async () => { phone.signIn(null); return true; },
      })],
      ["the token's account can't be read", (phone: ReturnType<typeof switchable>) => {
        phone.session.getToken = async () => "clerk-token";
        return { confirmClaim: async () => true };
      }],
    ])("when %s", async (_, arrange) => {
      world.storeKit.boughtOutsideApp(PLAN);
      world.platform.restoreAnswer = unclaimedUntilAgreed;
      const phone = switchable();

      const outcome = await restore.restoreAppStorePurchases(phone.session, arrange(phone));

      expect(world.platform.restores).toHaveLength(1);
      expect(world.platform.restores[0]).not.toHaveProperty("claim");
      expect(outcome).toEqual({ kind: "failed" });
    });

    it("and Restore tried again asks naming the account now signed in", async () => {
      world.storeKit.boughtOutsideApp(PLAN);
      world.platform.restoreAnswer = unclaimedUntilAgreed;
      const phone = switchable();
      await restore.restoreAppStorePurchases(phone.session, { confirmClaim: async () => { phone.signIn("user_b"); return true; } });
      const confirmClaim = jest.fn(async () => true);

      const outcome = await restore.restoreAppStorePurchases(phone.session, { confirmClaim });

      expect(confirmClaim).toHaveBeenCalledWith({ userId: "user_b", email: "user_b@example.com" });
      expect(world.platform.restores.at(-1)).toMatchObject({ claim: true });
      expect(world.platform.restoreAuthorizations.at(-1)).toBe(`Bearer ${sessionToken("user_b")}`);
      expect(outcome).toMatchObject({ kind: "restored", restored: 1 });
    });

    it("when the token can't be fetched", async () => {
      world.storeKit.boughtOutsideApp(PLAN);
      world.platform.restoreAnswer = unclaimedUntilAgreed;
      const phone = switchable();
      let asked = false;
      const fetchToken = phone.session.getToken as () => Promise<string | null>;
      phone.session.getToken = async () => {
        if (asked) throw new Error("token fetch failed");
        return fetchToken();
      };

      const outcome = await restore.restoreAppStorePurchases(phone.session, { confirmClaim: async () => { asked = true; return true; } });

      expect(world.platform.restores).toHaveLength(1);
      expect(outcome).toEqual({ kind: "failed" });
    });

    it("when no account is signed in, without asking", async () => {
      world.storeKit.boughtOutsideApp(PLAN);
      world.platform.restoreAnswer = unclaimedUntilAgreed;
      const confirmClaim = jest.fn(async () => true);

      const outcome = await restore.restoreAppStorePurchases({ ...session(), account: () => null }, { confirmClaim });

      expect(confirmClaim).not.toHaveBeenCalled();
      expect(world.platform.restores).toHaveLength(1);
      expect(outcome).toEqual({ kind: "failed" });
    });
  });

  it("does not ask when every purchase is already this account's", async () => {
    world.storeKit.boughtOutsideApp(PLAN);
    world.platform.restoreAnswer = counts({ restored: 1 });
    const confirmClaim = jest.fn(async () => true);

    await restore.restoreAppStorePurchases(session(), { confirmClaim });

    expect(confirmClaim).not.toHaveBeenCalled();
    expect(world.platform.restores).toHaveLength(1);
  });

  it("reports a charge it could not apply in its own count", async () => {
    world.storeKit.boughtOutsideApp(PLAN);
    world.platform.restoreAnswer = counts({ notApplied: 1 });

    expect(await restore.restoreAppStorePurchases(session())).toMatchObject({ kind: "restored", notApplied: 1 });
  });
});

describe("what the paywall says", () => {
  const counts = { restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 };

  it("says Apple took a payment it could not apply, ahead of anything restored", () => {
    expect(afterRestore({ kind: "restored", ...counts, restored: 1, notApplied: 1 })).toEqual({ kind: "show", screen: { kind: "needs-support" } });
  });

  it("changes nothing when the owner said no to linking a purchase", () => {
    expect(afterRestore({ kind: "restored", ...counts, unclaimed: 1 })).toEqual({ kind: "stay" });
  });

  it("says nothing was charged when another device is buying a plan for this account", () => {
    const step = afterPurchase({ kind: "refused", code: "purchase_in_progress", charged: false });
    expect(step).toEqual({ kind: "show", screen: { kind: "failed", message: expect.stringMatching(/haven’t been charged/) } });
  });
});
