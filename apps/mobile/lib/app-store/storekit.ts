import { Platform } from "react-native";
import { initConnection, type Purchase, type PurchaseIOS } from "expo-iap";
import { resolveMatrixAppStoreProduct, type MatrixAppStoreProduct } from "@matrix-os/contracts";

import type { RequestToken } from "@/lib/requests/http";

/** A signed-in Matrix account, as Clerk names it. */
export interface AppStoreAccount {
  userId: string;
  email: string | null;
}

/** What every App Store step needs: the owner's session and a way to wait between retries. */
export interface AppStoreSession {
  getToken: RequestToken;
  /**
   * Waits between attempts to confirm a purchase, and for StoreKit's event
   * after a purchase; ends early once `signal` aborts. Tests pass one that
   * returns at once.
   */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * The signed-in Matrix account: a plan purchase's intent is kept per
   * account, and Restore names the email before it links a purchase that has
   * no account. Without it nothing is kept and Restore names no address.
   */
  account?: () => AppStoreAccount | null;
}

/**
 * StoreKit is used on iOS only. Android does not link expo-iap at all
 * (package.json `expo.autolinking.android.exclude`), so nothing here may
 * reach the native module there.
 */
export function isAppStoreRuntime(): boolean {
  return Platform.OS === "ios";
}

let connection: Promise<boolean> | null = null;

/** One StoreKit connection per launch; a failed attempt is retried by the next caller. */
export function connectToAppStore(): Promise<boolean> {
  connection ??= initConnection().then((connected) => {
    if (!connected) connection = null;
    return connected;
  }, (error: unknown) => {
    connection = null;
    throw error;
  });
  return connection;
}

/** A StoreKit purchase with the transaction ID every App Store step keys on. */
export function isApplePurchase(purchase: Purchase): purchase is PurchaseIOS & { transactionId: string } {
  return purchase.store === "apple" && typeof purchase.transactionId === "string" && purchase.transactionId.length > 0;
}

/** The Matrix item a StoreKit purchase sells, or undefined for a product outside the catalog. */
export function matrixProductOf(purchase: Pick<Purchase, "productId">): MatrixAppStoreProduct | undefined {
  return resolveMatrixAppStoreProduct(purchase.productId);
}

/** The signed transaction (JWS) StoreKit hands the app for a purchase. */
export function signedTransactionOf(purchase: PurchaseIOS): string | null {
  const token = purchase.purchaseToken;
  return typeof token === "string" && token.length > 0 ? token : null;
}

/** StoreKit reports the appAccountToken in upper case; the server sends it in lower case. */
export function sameAppAccountToken(expected: string, actual: string | null | undefined): boolean {
  return typeof actual === "string" && actual.toLowerCase() === expected.toLowerCase();
}

/** Resolves after `ms`, or at once when `signal` aborts, clearing its timer. */
export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export function logAppStore(event: string, error?: unknown): void {
  console.warn(`[mobile] app store ${event}`, error instanceof Error ? error.name : error === undefined ? "" : "unknown");
}
