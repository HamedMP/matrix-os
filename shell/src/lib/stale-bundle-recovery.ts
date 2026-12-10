export const STALE_BUNDLE_RECOVERY_STORAGE_KEY = "matrix:stale-bundle-recovery:v1";

const NEXT_STATIC_ASSET_PATTERN = /\/_next\/static\//i;
const WEBPACK_RUNTIME_PATTERN = /\bwebpack-[a-z0-9_-]{8,}\.js\b/i;
const CHUNK_LOAD_MESSAGE_PATTERN = /(?:Loading (?:CSS )?chunk\s+.+\s+failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module)/i;

export interface StaleBundleFailure {
  fingerprint: string;
  kind: "chunk-load";
}

interface RecoveryClaim {
  attemptedAt: number;
  fingerprint: string;
  version: 1;
}

interface RecoveryDependencies {
  now?: () => number;
  reload?: () => void;
  /** Replaces the browser's HTTP-cache entry for the failed asset before reloading. */
  refreshAsset?: (url: string) => Promise<unknown>;
  origin?: string;
  storage?: Storage;
}

const ASSET_REFRESH_TIMEOUT_MS = 5_000;
// Webpack: "Loading chunk 8974 failed.\n(error: https://host/_next/static/chunks/app/page-x.js)"
const FAILED_ASSET_URL_PATTERN = /\((?:error|timeout|missing):\s*([^\s)]+)\)/i;

/**
 * The same-origin Next static URL a chunk error names, or null. Only that URL
 * may be refetched: the message is page-controlled data, not a trusted target.
 */
export function failedNextAssetUrl(error: unknown, origin: string): string | null {
  if (!(error instanceof Error)) return null;
  const candidate = error.message.match(FAILED_ASSET_URL_PATTERN)?.[1];
  if (!candidate) return null;
  try {
    const url = new URL(candidate, origin);
    if (url.origin !== origin || !NEXT_STATIC_ASSET_PATTERN.test(url.pathname)) return null;
    return url.href;
  } catch (err: unknown) {
    if (!(err instanceof TypeError)) {
      console.warn("[stale-bundle-recovery] Unexpected asset URL parse failure:", err instanceof Error ? err.name : typeof err);
    }
    return null;
  }
}

async function refreshAssetInHttpCache(url: string): Promise<void> {
  // `cache: "reload"` skips the stored entry and overwrites it, so a failure
  // response an older platform cached as `immutable` cannot outlive the reload.
  const response = await fetch(url, {
    cache: "reload",
    credentials: "same-origin",
    signal: AbortSignal.timeout(ASSET_REFRESH_TIMEOUT_MS),
  });
  // `fetch` settles on headers. Reading the body to the end lets the cache
  // entry finish writing before the reload cancels in-flight requests.
  await response.arrayBuffer();
}

export function classifyStaleBundleError(error: unknown): StaleBundleFailure | null {
  if (!(error instanceof Error)) return null;

  const details = `${error.message}\n${error.stack ?? ""}`;
  const isWebpackChunkError = error.name === "ChunkLoadError";
  const isNextAssetLoadError = NEXT_STATIC_ASSET_PATTERN.test(details)
    && CHUNK_LOAD_MESSAGE_PATTERN.test(error.message);
  if (!isWebpackChunkError && !isNextAssetLoadError) return null;

  return {
    fingerprint: details.match(WEBPACK_RUNTIME_PATTERN)?.[0]?.toLowerCase() ?? "unknown-next-runtime",
    kind: "chunk-load",
  };
}

export function recoverFromStaleBundleError(
  error: unknown,
  dependencies: RecoveryDependencies = {},
): boolean {
  const failure = classifyStaleBundleError(error);
  if (!failure) return false;
  const browserWindow = typeof window === "undefined" ? undefined : window;
  if (!dependencies.storage && !browserWindow) return false;

  const reload = dependencies.reload ?? (() => browserWindow!.location.reload());
  const now = dependencies.now ?? Date.now;

  try {
    const storage = dependencies.storage ?? browserWindow!.sessionStorage;
    const stored = storage.getItem(STALE_BUNDLE_RECOVERY_STORAGE_KEY);
    if (stored) {
      const claim = parseRecoveryClaim(stored);
      if (!claim || claim.fingerprint === failure.fingerprint) return false;
    }

    const claim: RecoveryClaim = {
      attemptedAt: now(),
      fingerprint: failure.fingerprint,
      version: 1,
    };
    storage.setItem(STALE_BUNDLE_RECOVERY_STORAGE_KEY, JSON.stringify(claim));
    const origin = dependencies.origin ?? browserWindow?.location.origin;
    const assetUrl = origin ? failedNextAssetUrl(error, origin) : null;
    if (!assetUrl) {
      reload();
      return true;
    }
    const refreshAsset = dependencies.refreshAsset ?? refreshAssetInHttpCache;
    // Reload whatever the refresh does: the claim above already bounds this to
    // one attempt per runtime generation, so a failed refresh cannot loop.
    void Promise.resolve()
      .then(() => refreshAsset(assetUrl))
      .catch((err: unknown) => {
        console.warn("[stale-bundle-recovery] Asset refresh failed before reload:", err instanceof Error ? err.name : typeof err);
      })
      .finally(reload);
    return true;
  } catch (err: unknown) {
    console.warn(
      "[stale-bundle-recovery] Automatic reload unavailable:",
      err instanceof Error ? err.name : typeof err,
    );
    return false;
  }
}

function parseRecoveryClaim(value: string): RecoveryClaim | null {
  try {
    const candidate: unknown = JSON.parse(value);
    if (!candidate || typeof candidate !== "object") return null;
    const claim = candidate as Partial<RecoveryClaim>;
    return claim.version === 1
      && typeof claim.attemptedAt === "number"
      && Number.isFinite(claim.attemptedAt)
      && typeof claim.fingerprint === "string"
      && claim.fingerprint.length > 0
      && claim.fingerprint.length <= 128
      ? claim as RecoveryClaim
      : null;
  } catch (err: unknown) {
    console.warn(
      "[stale-bundle-recovery] Ignoring an invalid recovery claim:",
      err instanceof Error ? err.name : typeof err,
    );
    return null;
  }
}
