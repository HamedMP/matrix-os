// A StoreKit 2 device and the platform's App Store routes, for the purchase
// suites. StoreKit is faked at expo-iap's native module (`ExpoIap`), so the
// real expo-iap JavaScript runs on top; the platform is faked at `fetch`.
// Purchase dicts and error envelopes follow expo-iap 6.7.2's native iOS side.
import {
  MATRIX_APP_STORE_CREDIT_PRODUCTS,
  MATRIX_APP_STORE_PLAN_PRODUCTS,
  MatrixAppStoreIntentRequestSchema,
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
  /** Answers requestPurchase in place of `next`: what StoreKit returns, after any events the test sends. */
  respond: ((sku: string, appAccountToken: string | null) => unknown) | null = null;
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
      if (this.respond) return this.respond(sku, appAccountToken ?? null);
      switch (this.next) {
        case "cancel":
          this.emit("purchase-error", { code: "user-cancelled", message: "Cancelled", productId: sku });
          throw nativeError("user-cancelled", "Cancelled");
        case "fail":
          this.emit("purchase-error", { code: "network-error", message: "Offline", productId: sku });
          throw nativeError("network-error", "Offline");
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
  readonly restores: Array<{ transactionIds: string[] }> = [];
  readonly statusQueries: URLSearchParams[] = [];
  intentRefusal: MatrixAppStoreErrorCode | "unknown_code" | null = null;
  /** Fields a newer server adds to its intent answer. */
  intentExtras: Record<string, unknown> = {};
  /** The answer for each posted transaction, or the default below. */
  answers = new Map<string, TransactionAnswer[]>();
  defaultAnswer: (transactionId: string) => TransactionAnswer = (transactionId) => {
    const product = resolveMatrixAppStoreProduct(this.storeKit.unfinished.get(transactionId)?.productId
      ?? this.storeKit.entitlements.get(transactionId)?.productId ?? "");
    return product?.kind === "credit" ? "credited" : "active";
  };
  restoreAnswer: Record<string, unknown> = { restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0 };
  /** Runs inside each transactions request; a test sets it to see how many requests run at once. */
  transactionDelay: (() => Promise<void>) | null = null;
  transactionsAtOnce = 0;
  mostTransactionsAtOnce = 0;
  /** What Restore claims: afterwards the transactions route answers already_processed for them. */
  claimOnRestore = new Set<string>();
  canPurchaseInApp = true;
  private intentCounter = 0;

  constructor(private readonly storeKit: FakeStoreKit) {}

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
      this.intents.push(request);
      if (this.intentRefusal) return json(this.intentRefusal === "rate_limited" ? 429 : 409, { error: "Purchase unavailable", code: this.intentRefusal });
      const productId = request.kind === "plan"
        ? MATRIX_APP_STORE_PLAN_PRODUCTS.find((product) => product.planSlug === request.planSlug)!.productId
        : MATRIX_APP_STORE_CREDIT_PRODUCTS.find((product) => product.pack === request.pack)!.productId;
      this.intentCounter += 1;
      return json(201, {
        intentId: `00000000-0000-4000-8000-${String(this.intentCounter).padStart(12, "0")}`,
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
      this.restores.push({ transactionIds: request.signedTransactions.map((signed) => signed.replace(/^jws\./, "")) });
      return json(200, this.restoreAnswer);
    }
    return json(404, { error: "Not found" });
  };

  private transaction(body: unknown): Response {
    const request = MatrixAppStoreTransactionRequestSchema.parse(body);
    const transactionId = request.signedTransaction.replace(/^jws\./, "");
    this.transactions.push({ transactionId, ...(request.intentId ? { intentId: request.intentId } : {}) });
    const queued = this.answers.get(transactionId);
    const answer = this.claimOnRestore.has(transactionId) && this.restores.length > 0
      ? "already_processed"
      : queued && queued.length > 0 ? (queued.length > 1 ? queued.shift()! : queued[0]!) : this.defaultAnswer(transactionId);
    if (answer === "network_down") throw new TypeError("Network request failed");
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

/** A phone with StoreKit and a reachable platform. */
export function createAppStoreWorld() {
  installNativeModule();
  const storeKit = new FakeStoreKit();
  current = storeKit;
  const platform = new FakeAppStorePlatform(storeKit);
  const fetchMock = jest.spyOn(global, "fetch").mockImplementation(platform.fetch);
  return {
    storeKit,
    platform,
    fetchMock,
    getToken: async () => "clerk-token",
    ownerToken: OWNER_TOKEN,
    dispose() {
      current = null;
      fetchMock.mockRestore();
    },
  };
}

export type AppStoreWorld = ReturnType<typeof createAppStoreWorld>;
