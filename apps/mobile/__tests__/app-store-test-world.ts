// A StoreKit 2 device and the platform's App Store routes, for the purchase
// suites. StoreKit is faked at expo-iap's native module (`ExpoIap`), so the
// real expo-iap JavaScript runs on top; the platform is faked at `fetch`.
// Purchase dicts and error envelopes follow expo-iap 6.7.2's native iOS side.
import * as SecureStore from "expo-secure-store";
import {
  MATRIX_APP_STORE_CREDIT_PRODUCTS,
  MATRIX_APP_STORE_PLAN_PRODUCTS,
  MatrixAppStoreIntentRequestSchema,
  MatrixAppStoreReleaseRequestSchema,
  MatrixAppStoreRestoreRequestSchema,
  MatrixAppStoreTransactionRequestSchema,
  resolveMatrixAppStoreProduct,
  type MatrixAppStoreErrorCode,
  type MatrixAppStoreTransactionStatus,
} from "@matrix-os/contracts";

type Listener = (payload: unknown) => void;
export type NativePurchase = Record<string, unknown> & { transactionId: string; productId: string };
export type BuyerAction = "buy" | "cancel" | "ask_to_buy" | "fail" | "no_result";
export type TransactionAnswer =
  | MatrixAppStoreTransactionStatus
  | { refuse: MatrixAppStoreErrorCode }
  /** Any other HTTP answer, such as a 502 from a proxy: no refusal code. */
  | { http: number; body?: string }
  /** A 200 with this body as it is, such as one from a newer server. */
  | { answer: Record<string, unknown> }
  | "network_down";

export const OWNER_TOKEN = "6f1c2b7e-3d4a-4b5c-8d9e-0a1b2c3d4e5f";
const ENVELOPE = "OPENIAP_ERROR_JSON:";

/**
 * Apple's transaction IDs never repeat, and expo-iap drops a transaction ID
 * it has already delivered to any listener in this process: IDs continue
 * across the tests of a file.
 */
let lastTransactionId = 2_000_000_100_000_000;

function nativeError(code: string, message: string): Error {
  return new Error(`${ENVELOPE}${JSON.stringify({ code, message })}`);
}

/** What the phone's StoreKit holds and does. */
export class FakeStoreKit {
  readonly listeners = new Map<string, Set<Listener>>();
  /** Transactions StoreKit keeps until the app finishes them. */
  readonly unfinished = new Map<string, NativePurchase>();
  /** Active subscriptions and owned non-consumables (Transaction.currentEntitlements). */
  readonly entitlements = new Map<string, NativePurchase>();
  readonly finished: Array<{ transactionId: string; consumable: boolean }> = [];
  readonly requests: Array<{ sku: string; appAccountToken: string | null; type: string }> = [];
  readonly prices = new Map<string, string>([
    ...MATRIX_APP_STORE_PLAN_PRODUCTS.map((product, index) => [product.productId, ["$99.99", "$49.99", "$19.99"][index]!] as const),
    ...MATRIX_APP_STORE_CREDIT_PRODUCTS.map((product) => [product.productId, `$${product.amountUsd}.00`] as const),
  ]);
  next: BuyerAction = "buy";
  /** The error StoreKit reports when `next` is "fail". */
  failCode = "network-error";
  /** Answers requestPurchase in place of `next`: what StoreKit returns, after any events the test sends. */
  respond: ((sku: string, appAccountToken: string | null) => unknown) | null = null;
  /** Runs as Apple's sheet opens, before StoreKit answers. */
  onSheet: ((sku: string) => void) | null = null;
  syncs = 0;
  /** Times Apple's manage-subscriptions sheet opened. */
  manageSheets = 0;
  /** Apple's manage-subscriptions sheet fails to open. */
  manageSheetError: Error | null = null;

  /** The native module expo-iap reads; installed under globalThis.expo.modules. */
  readonly module = {
    initConnection: async () => true,
    endConnection: async () => true,
    addListener: (event: string, listener: Listener) => {
      const set = this.listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      this.listeners.set(event, set);
      return { remove: () => set.delete(listener) };
    },
    removeListener: (event: string, listener: Listener) => {
      this.listeners.get(event)?.delete(listener);
    },
    fetchProducts: async ({ skus, type }: { skus: string[]; type: string }) => skus.flatMap((sku) => {
      const price = this.prices.get(sku);
      const product = resolveMatrixAppStoreProduct(sku);
      if (!price || !product) return [];
      const kind = product.kind === "plan" ? "subs" : "in-app";
      if (type !== "all" && type !== kind) return [];
      return [{
        id: sku, platform: "ios", type: kind, title: sku, description: sku, displayName: sku,
        displayPrice: price, price: Number(price.slice(1)), currency: "USD",
      }];
    }),
    requestPurchase: async (payload: { type: string; request: { apple: { sku: string; appAccountToken?: string | null } } }) => {
      const { sku, appAccountToken } = payload.request.apple;
      this.requests.push({ sku, appAccountToken: appAccountToken ?? null, type: payload.type });
      this.onSheet?.(sku);
      if (this.respond) return this.respond(sku, appAccountToken ?? null);
      switch (this.next) {
        case "cancel":
          this.emit("purchase-error", { code: "user-cancelled", message: "Cancelled", productId: sku });
          throw nativeError("user-cancelled", "Cancelled");
        case "fail":
          this.emit("purchase-error", { code: this.failCode, message: "Failed", productId: sku });
          throw nativeError(this.failCode, "Failed");
        case "no_result":
          // expo-iap's native requestPurchase may return nothing and send no event.
          this.deferred.push({ sku, appAccountToken: appAccountToken ?? null });
          return null;
        case "ask_to_buy":
          this.emit("purchase-error", { code: "deferred-payment", message: "Waiting for approval", productId: sku });
          this.deferred.push({ sku, appAccountToken: appAccountToken ?? null });
          return null;
        default: {
          const purchase = this.charge(sku, appAccountToken ?? null);
          this.emit("purchase-updated", purchase);
          return purchase;
        }
      }
    },
    finishTransaction: async (purchase: { transactionId: string }, consumable: boolean) => {
      this.unfinished.delete(purchase.transactionId);
      this.finished.push({ transactionId: purchase.transactionId, consumable });
      return true;
    },
    getAvailableItems: async () => [...this.entitlements.values()],
    getPendingTransactionsIOS: async () => [...this.unfinished.values()],
    showManageSubscriptionsIOS: async () => {
      if (this.manageSheetError) throw this.manageSheetError;
      this.manageSheets += 1;
      return [];
    },
    syncIOS: async () => {
      this.syncs += 1;
      return true;
    },
  };

  /** Ask to Buy purchases waiting for a parent. */
  readonly deferred: Array<{ sku: string; appAccountToken: string | null }> = [];

  emit(event: string, payload: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(payload);
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  /** A purchase as StoreKit describes one, with nothing charged or recorded. */
  receipt(sku: string, appAccountToken: string | null, overrides: Record<string, unknown> = {}): NativePurchase {
    lastTransactionId += 1;
    const transactionId = String(lastTransactionId);
    return {
      id: transactionId,
      transactionId,
      productId: sku,
      store: "apple",
      platform: "ios",
      quantity: 1,
      purchaseState: "purchased",
      isAutoRenewing: resolveMatrixAppStoreProduct(sku)?.kind === "plan",
      transactionDate: Date.now(),
      // StoreKit hands the signed transaction (JWS) to the app as the token.
      purchaseToken: `jws.${transactionId}`,
      originalTransactionIdentifierIOS: transactionId,
      // StoreKit reports the UUID in upper case.
      appAccountToken: appAccountToken?.toUpperCase() ?? null,
      environmentIOS: "Sandbox",
      ...overrides,
    };
  }

  /** Apple charges and StoreKit records an unfinished transaction. */
  charge(sku: string, appAccountToken: string | null, originalTransactionId?: string): NativePurchase {
    const plan = resolveMatrixAppStoreProduct(sku)?.kind === "plan";
    // A plan change keeps the subscription; a new plan or a pack starts its own.
    const current = plan ? [...this.entitlements.values()].find((held) => resolveMatrixAppStoreProduct(held.productId)?.kind === "plan") : undefined;
    const purchase = this.receipt(sku, appAccountToken);
    purchase.originalTransactionIdentifierIOS = originalTransactionId ?? (current?.originalTransactionIdentifierIOS as string | undefined) ?? purchase.transactionId;
    const { transactionId } = purchase;
    this.unfinished.set(transactionId, purchase);
    if (plan) {
      if (current) this.entitlements.delete(current.transactionId);
      this.entitlements.set(transactionId, purchase);
    }
    return purchase;
  }

  /** A parent approves the oldest Ask to Buy purchase; it arrives through Transaction.updates. */
  approve(): NativePurchase {
    const request = this.deferred.shift();
    if (!request) throw new Error("nothing to approve");
    const purchase = this.charge(request.sku, request.appAccountToken);
    this.emit("purchase-updated", purchase);
    return purchase;
  }

  /** A purchase made outside the app (an offer code): no appAccountToken. */
  boughtOutsideApp(sku: string): NativePurchase {
    return this.charge(sku, null);
  }

  /** StoreKit delivers an update (a renewal) through Transaction.updates. */
  deliver(purchase: NativePurchase): void {
    this.emit("purchase-updated", purchase);
  }
}

/** The platform's App Store routes as the app sees them over HTTP. */
export class FakeAppStorePlatform {
  readonly intents: Array<Record<string, unknown>> = [];
  readonly transactions: Array<{ transactionId: string; intentId?: string }> = [];
  readonly restores: Array<{ transactionIds: string[]; claim?: boolean }> = [];
  /** The Authorization header each Restore came with, in order. */
  readonly restoreAuthorizations: Array<string | null> = [];
  /** Intents the app gave back. */
  readonly releases: string[] = [];
  /** `lost`: the platform gives the intent back, and the answer never reaches the app. */
  releaseAnswer: "released" | "network_down" | "lost" = "released";
  /** While set, a give-back is done on the platform at once, and its answer waits for this. */
  releaseDelay: Promise<void> | null = null;
  /**
   * The platform's plan intents: the one each replaced, and whether it holds
   * the account's place. Giving one back, or refusing its charge, reopens the
   * newest it replaced that can still be bought (spec 2796).
   */
  readonly ledger = new Map<string, { replaces: string | null; status: "open" | "replaced" | "released" | "fulfilled" | "refused" }>();
  readonly statusQueries: URLSearchParams[] = [];
  intentRefusal: MatrixAppStoreErrorCode | "unknown_code" | null = null;
  /**
   * `lost`: the platform reserves the intent, and the answer never reaches the
   * app. `network_down`: the request never reaches the platform.
   */
  intentAnswer: "ok" | "lost" | "network_down" | "late" = "ok";
  /** While set, a plan start is reserved at once, and its answer waits for this. */
  intentDelay: Promise<void> | null = null;
  /** A `late` start: the app timed out, and the platform reserves it only when `arriveLate` runs. */
  private lateStart: (() => void) | null = null;
  /** The intent ids the platform received, in order; the app makes a plan intent's id. */
  readonly issued: string[] = [];
  /** Fields a newer server adds to its intent answer. */
  intentExtras: Record<string, unknown> = {};
  /** The answer for each posted transaction, or the default below. */
  answers = new Map<string, TransactionAnswer[]>();
  defaultAnswer: (transactionId: string) => TransactionAnswer = (transactionId) => {
    const product = resolveMatrixAppStoreProduct(this.storeKit.unfinished.get(transactionId)?.productId
      ?? this.storeKit.entitlements.get(transactionId)?.productId ?? "");
    return product?.kind === "credit" ? "credited" : "active";
  };
  /** Restore's counts, or a function of the owner's consent to link purchases with no account. */
  restoreAnswer: Record<string, unknown> | ((claim: boolean) => Record<string, unknown>) = { restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0 };
  /** Runs inside each transactions request; a test sets it to see how many requests run at once. */
  transactionDelay: (() => Promise<void>) | null = null;
  transactionsAtOnce = 0;
  mostTransactionsAtOnce = 0;
  /** What Restore claims: afterwards the transactions route answers already_processed for them. */
  claimOnRestore = new Set<string>();
  canPurchaseInApp = true;
  private intentCounter = 0;

  constructor(private readonly storeKit: FakeStoreKit) {}

  /** The `late` start reaches the platform after the app stopped waiting. */
  arriveLate(): void {
    this.lateStart?.();
    this.lateStart = null;
  }

  /** The `n`th intent the platform received (from 1). */
  intentId(n: number): string {
    const id = this.issued[n - 1];
    if (!id) throw new Error(`no intent ${n}`);
    return id;
  }

  answer(transactionId: string, ...answers: TransactionAnswer[]): void {
    this.answers.set(transactionId, answers);
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) as unknown : undefined;
    if (url.pathname === "/billing/status") {
      this.statusQueries.push(url.searchParams);
      return json(200, statusBody(this.canPurchaseInApp));
    }
    if (url.pathname === "/billing/app-store/intents") {
      const request = MatrixAppStoreIntentRequestSchema.parse(body);
      if (this.intentAnswer === "network_down") throw new TypeError("Network request failed");
      if (this.intentAnswer === "late" && request.kind === "plan" && request.intentId) {
        const intentId = request.intentId;
        this.lateStart = () => {
          this.intents.push(request);
          this.issued.push(intentId);
          this.reserve(intentId, request);
        };
        throw new TypeError("Network request failed");
      }
      this.intents.push(request);
      if (this.intentRefusal) return json(this.intentRefusal === "rate_limited" ? 429 : 409, { error: "Purchase unavailable", code: this.intentRefusal });
      const productId = request.kind === "plan"
        ? MATRIX_APP_STORE_PLAN_PRODUCTS.find((product) => product.planSlug === request.planSlug)!.productId
        : MATRIX_APP_STORE_CREDIT_PRODUCTS.find((product) => product.pack === request.pack)!.productId;
      this.intentCounter += 1;
      const intentId = request.kind === "plan" && request.intentId
        ? request.intentId
        : `00000000-0000-4000-8000-${String(this.intentCounter).padStart(12, "0")}`;
      this.issued.push(intentId);
      if (request.kind === "plan") this.reserve(intentId, request);
      if (this.intentDelay) await this.intentDelay;
      if (this.intentAnswer === "lost") throw new TypeError("Network request failed");
      return json(201, {
        intentId,
        productId,
        appAccountToken: OWNER_TOKEN,
        ...this.intentExtras,
      });
    }
    if (url.pathname === "/billing/app-store/transactions") {
      this.transactionsAtOnce += 1;
      this.mostTransactionsAtOnce = Math.max(this.mostTransactionsAtOnce, this.transactionsAtOnce);
      try {
        await this.transactionDelay?.();
        return this.transaction(body);
      } finally {
        this.transactionsAtOnce -= 1;
      }
    }
    if (url.pathname === "/billing/app-store/restore") {
      const request = MatrixAppStoreRestoreRequestSchema.parse(body);
      this.restoreAuthorizations.push(new Headers(init?.headers).get("authorization"));
      this.restores.push({
        transactionIds: request.signedTransactions.map((signed) => signed.replace(/^jws\./, "")),
        ...(request.claim === undefined ? {} : { claim: request.claim }),
      });
      return json(200, typeof this.restoreAnswer === "function" ? this.restoreAnswer(request.claim === true) : this.restoreAnswer);
    }
    if (url.pathname === "/billing/app-store/intents/release") {
      const { intentId } = MatrixAppStoreReleaseRequestSchema.parse(body);
      if (this.releaseAnswer === "network_down") throw new TypeError("Network request failed");
      this.releases.push(intentId);
      const answer = this.giveBack(intentId);
      if (this.releaseDelay) await this.releaseDelay;
      if (this.releaseAnswer === "lost") throw new TypeError("Network request failed");
      return json(200, answer);
    }
    return json(404, { error: "Not found" });
  };

  private reserve(intentId: string, request: { replacesIntentId?: string; notBoughtIntentIds?: string[] }): void {
    for (const id of request.notBoughtIntentIds ?? []) this.giveBack(id);
    // Lax: the platform refuses another device (spec 2796); this fake lets every request in.
    for (const entry of this.ledger.values()) if (entry.status === "open") entry.status = "replaced";
    this.ledger.set(intentId, { replaces: request.replacesIntentId ?? null, status: "open" });
  }

  private giveBack(intentId: string): { released: boolean; reopenedIntentId: string | null } {
    const entry = this.ledger.get(intentId);
    if (entry?.status !== "open") return { released: false, reopenedIntentId: null };
    entry.status = "released";
    return { released: true, reopenedIntentId: this.reopen(entry.replaces) };
  }

  private reopen(replaced: string | null): string | null {
    for (let id = replaced; id; ) {
      const entry = this.ledger.get(id);
      if (entry?.status === "released") { id = entry.replaces; continue; }
      if (entry?.status !== "replaced") return null;
      entry.status = "open";
      return id;
    }
    return null;
  }

  /** The platform's side of a transaction sent with its intent. */
  private settleIntent(intentId: string | undefined, answer: TransactionAnswer): void {
    const entry = intentId ? this.ledger.get(intentId) : undefined;
    if (!entry) return;
    if (answer === "active" || answer === "already_processed") entry.status = "fulfilled";
    if (typeof answer === "object" && "refuse" in answer && ["billed_elsewhere", "linked_to_another_account", "invalid_purchase"].includes(answer.refuse)) {
      const wasOpen = entry.status === "open";
      entry.status = "refused";
      if (wasOpen) this.reopen(entry.replaces);
    }
  }

  private transaction(body: unknown): Response {
    const request = MatrixAppStoreTransactionRequestSchema.parse(body);
    const transactionId = request.signedTransaction.replace(/^jws\./, "");
    this.transactions.push({ transactionId, ...(request.intentId ? { intentId: request.intentId } : {}) });
    const queued = this.answers.get(transactionId);
    const answer = this.claimOnRestore.has(transactionId) && this.restores.length > 0
      ? "already_processed"
      : queued && queued.length > 0 ? (queued.length > 1 ? queued.shift()! : queued[0]!) : this.defaultAnswer(transactionId);
    if (answer === "network_down") throw new TypeError("Network request failed");
    this.settleIntent(request.intentId, answer);
    if (typeof answer === "string") return json(200, { status: answer });
    if ("http" in answer) return new Response(answer.body ?? JSON.stringify({ error: "Server error" }), { status: answer.http });
    if ("answer" in answer) return json(200, answer.answer);
    return json(answer.refuse === "unavailable" ? 503 : answer.refuse === "invalid_purchase" ? 400 : 409, { error: "Purchase unavailable", code: answer.refuse });
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function statusBody(canPurchaseInApp: boolean) {
  return {
    entitlement: null,
    access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
    trialOffer: { eligible: false, durationDays: 7 },
    activeCheckout: null,
    canPurchaseInApp,
    appStoreOffer: canPurchaseInApp ? {
      plans: MATRIX_APP_STORE_PLAN_PRODUCTS.map((product) => ({
        planSlug: product.planSlug,
        productId: product.productId,
        machines: [{ regionSlug: "region_hel1", vcpus: 2, memoryGb: 4, diskGb: 80 }],
      })),
      creditPacks: MATRIX_APP_STORE_CREDIT_PRODUCTS.map((product) => ({ pack: product.pack, productId: product.productId })),
    } : null,
  };
}

let current: FakeStoreKit | null = null;

/**
 * expo-iap resolves `ExpoIap` once per test file and keeps it, so the native
 * module installed is a fixed stand-in that calls the current test's StoreKit.
 */
function installNativeModule(): void {
  const expo = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo;
  if (expo.modules.ExpoIap) return;
  const methods = Object.keys(new FakeStoreKit().module) as Array<keyof FakeStoreKit["module"]>;
  expo.modules.ExpoIap = Object.fromEntries(methods.map((method) => [method, (...args: unknown[]) => {
    if (!current) throw new Error("StoreKit used outside a test");
    return (current.module[method] as (...params: unknown[]) => unknown)(...args);
  }]));
}

/** Backs expo-secure-store (mocked in jest.setup.js) with `items`: the phone's keychain. */
function useKeychain(items: Map<string, string>, store: typeof SecureStore = SecureStore): void {
  jest.mocked(store.getItemAsync).mockImplementation(async (key: string) => items.get(key) ?? null);
  jest.mocked(store.setItemAsync).mockImplementation(async (key: string, value: string) => { items.set(key, value); });
  jest.mocked(store.deleteItemAsync).mockImplementation(async (key: string) => { items.delete(key); });
}

/** A Clerk session token for `userId`: Clerk names the user in `sub`. The signature is never checked here. */
export function sessionToken(userId: string): string {
  return `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: userId })).toString("base64url")}.signature`;
}

/** A phone with StoreKit and a reachable platform. */
export function createAppStoreWorld() {
  installNativeModule();
  const keychain = new Map<string, string>();
  useKeychain(keychain);
  const storeKit = new FakeStoreKit();
  current = storeKit;
  const platform = new FakeAppStorePlatform(storeKit);
  const fetchMock = jest.spyOn(global, "fetch").mockImplementation(platform.fetch);
  return {
    storeKit,
    platform,
    fetchMock,
    keychain,
    /** Backs another module registry's expo-secure-store (the app after a restart) with the same keychain. */
    useKeychain: (store: typeof SecureStore) => useKeychain(keychain, store),
    getToken: async () => "clerk-token",
    ownerToken: OWNER_TOKEN,
    dispose() {
      current = null;
      fetchMock.mockRestore();
    },
  };
}

export type AppStoreWorld = ReturnType<typeof createAppStoreWorld>;
