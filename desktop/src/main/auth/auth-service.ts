import type { VerifiedDesktopPreviewContext } from "../preview-pair-context";
import type { PreviewPairProfileBinding } from "@matrix-os/contracts/preview-pair-launch";
import { PreviewPairAuthMismatch, assertPreviewPairCredential, matchesPreviewPairCache,
  previewPairContextExpired, previewPairProfileBinding } from "./preview-pair-binding";
import {
  MatrixComputerListSchema,
  RuntimeSelectionRequestSchema,
  RuntimeSelectionResponseSchema,
  type MatrixComputerList,
} from "@matrix-os/contracts";
// Trusted-core auth orchestration: owns the device flow, the credential, and
// the connection profile. The renderer only ever sees status snapshots.
import type { CredentialStore, StoredCredential } from "./credential-store";
import {
  DeviceFlowError,
  pollForToken,
  requestDeviceCode,
  type DeviceCodeResponse,
} from "./device-auth";

export interface ConnectionProfile {
  previewPair?: PreviewPairProfileBinding;
  handle: string;
  userId: string;
  platformHost: string;
  runtimeSlot: string;
  displayName?: string;
  imageUrl?: string;
  email?: string;
}

interface AuthStatusBase {
  runtimeSlot: string;
  platformHost: string;
  // Monotonic credential generation. Advances on every credential replacement
  // or drop so renderer caches keyed on identity cannot survive a session swap
  // that keeps the same handle/host/slot.
  authGeneration: number;
}

export type AuthStatus =
  | (AuthStatusBase & {
      signedIn: true;
      handle: string;
      userId: string;
      displayName?: string;
      imageUrl?: string;
      email?: string;
    })
  | (AuthStatusBase & {
      signedIn: false;
    });

export type PollResult = {
  status: "pending" | "authorized" | "expired";
  /** `denied`: the owner pressed Deny on the approval page (spec 2792 LC-2). */
  reason?: "preview_account_mismatch" | "denied";
  profile?: { handle: string; userId: string };
};

export type DeviceAuthIntent = "sign-up" | "sign-in";

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

// Re-authenticate slightly before the token's real expiry so an in-flight
// request doesn't race the cutoff.
const EXPIRY_SKEW_MS = 30_000;
const RUNTIME_SELECTION_TIMEOUT_MS = 10_000;
/** How long a platform-confirmed token is trusted before another renderer 401 checks it again. */
const SESSION_CONFIRM_TTL_MS = 30_000;
/** After a check that couldn't answer, how long further renderer 401s wait before checking again. */
const SESSION_CHECK_BACKOFF_MS = 10_000;
/** This many confirmed-valid renderer 401s within the window means the computer refuses the sign-in (t22n P2). */
const SESSION_REJECTED_LIMIT = 3;
const SESSION_REJECTED_WINDOW_MS = 120_000;
const RUNTIME_SELECTION_RESPONSE_LIMIT = 16 * 1024;
const RUNTIME_SELECTION_ERROR = "Computer switch failed. Try again.";
const RETRY_AFTER_MIN_MS = 1_000;
const RETRY_AFTER_MAX_MS = 5 * 60_000;

/** The platform's shared per-owner limit on computer credentials was hit. */
export class RuntimeTokenRateLimitedError extends Error {
  constructor(readonly retryAfterMs: number) {
    super(RUNTIME_SELECTION_ERROR);
    this.name = "RuntimeTokenRateLimitedError";
  }
}

function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get("retry-after"));
  const requested = Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 60_000;
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, requested));
}

async function readBoundedResponseText(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      totalBytes += chunk.value.byteLength;
      if (totalBytes > RUNTIME_SELECTION_RESPONSE_LIMIT) {
        await reader.cancel();
        throw new Error("runtime selection response too large");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

interface AuthServiceDeps {
  previewContext?: VerifiedDesktopPreviewContext;
  /** Native callback for this build's channel; defaults to the stable scheme. */
  authRedirectUri?: string;
  credentialStore: CredentialStore;
  platformHost: string;
  runtimeSelectionOrigin: string;
  fetchFn?: FetchFn;
  now?: () => number;
  loadProfile: () => Promise<ConnectionProfile | null>;
  saveProfile: (profile: ConnectionProfile) => Promise<void>;
  clearProfile: () => Promise<void>;
  onAuthChanged: (status: AuthStatus) => void;
  /** The computer keeps refusing a token the platform keeps confirming (t22n P2): the renderer offers 'Sign in again'. */
  onSessionRejected?: () => void;
}

export class AuthService {
  private credential: StoredCredential | null = null;
  private authGeneration = 0;
  private profile: ConnectionProfile | null = null;
  private flowState: "idle" | "pending" | "authorized" | "expired" = "idle";
  private flowNonce = 0;
  private flowFailureReason: "preview_account_mismatch" | "denied" | undefined;
  private persistenceTail: Promise<void> = Promise.resolve();
  private pendingDeviceCode: Pick<DeviceCodeResponse, "userCode" | "verificationUri" | "expiresIn"> | null = null;
  /** The in-flight check for a renderer-reported 401, shared by concurrent reports. */
  private sessionCheck: Promise<void> | null = null;
  /** The credential the platform last confirmed valid, and when (ms), so repeated reports don't re-check it. */
  private confirmedValid: { credential: StoredCredential; at: number } | null = null;
  /** When the last check couldn't answer (ms), for the back-off. */
  private checkUnavailableAt: number | null = null;
  /** Times (ms) of renderer 401 reports that ended with the token still valid, for the current credential. */
  private rejectedWhileValid: { credential: StoredCredential; at: number[] } | null = null;
  private readonly deps: AuthServiceDeps;

  constructor(deps: AuthServiceDeps) {
    if (deps.previewContext && (deps.platformHost !== deps.previewContext.apiOrigin || deps.runtimeSelectionOrigin !== deps.previewContext.apiOrigin)) {
      throw new PreviewPairAuthMismatch(deps.previewContext.role);
    }
    this.deps = deps;
  }

  async init(): Promise<void> {
    this.credential = await this.deps.credentialStore.load();
    this.profile = await this.deps.loadProfile();
    const preview = this.deps.previewContext;
    if (preview && (this.credential || this.profile) && !matchesPreviewPairCache(preview, this.credential, this.profile, this.now())) {
      this.replaceCredential(null); this.profile = null;
      for (const clear of [() => this.deps.credentialStore.clear(), () => this.deps.clearProfile()]) {
        try { await clear(); } catch (error: unknown) { console.warn("[auth] preview cache retirement failed", error instanceof Error ? error.name : "UnknownError"); }
      }
    }
    if (this.isExpired()) {
      this.credential = null;
      try {
        await this.deps.credentialStore.clear();
      } catch (err: unknown) {
        console.warn(
          "[auth] failed to clear expired credential:",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private runPersistence<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.persistenceTail.then(operation, operation);
    this.persistenceTail = result.then(() => undefined, () => undefined);
    return result;
  }

  // A credential past (or within the skew window of) its expiry is unusable;
  // sending it would just earn a 401, so treat it as signed-out.
  private isExpired(): boolean {
    return this.credential !== null && (this.credential.expiresAt <= this.now() + EXPIRY_SKEW_MS
      || Boolean(this.deps.previewContext && previewPairContextExpired(this.deps.previewContext, this.now())));
  }

  getToken(): string | null {
    this.expireCredentialIfNeeded();
    if (!this.credential) return null;
    return this.credential.accessToken;
  }

  getGatewayOrigin(): string {
    if (this.deps.previewContext) return this.deps.previewContext.apiOrigin;
    const profile = this.credential && this.profile?.userId !== this.credential.userId
      ? null
      : this.profile;
    return profile?.platformHost ?? this.deps.platformHost;
  }

  getStatus(): AuthStatus {
    this.expireCredentialIfNeeded();
    return this.currentStatus();
  }

  private currentStatus(): AuthStatus {
    const signedIn = this.credential !== null && !this.isExpired();
    const credential = signedIn ? this.credential : null;
    const authenticatedProfile = credential && this.profile?.userId === credential.userId
      ? this.profile
      : null;
    if (!credential) {
      return {
        signedIn: false,
        runtimeSlot: this.deps.previewContext?.runtimeSlot ?? this.profile?.runtimeSlot ?? "primary",
        platformHost: this.getGatewayOrigin(),
        authGeneration: this.authGeneration,
      };
    }
    return {
      signedIn: true,
      handle: credential.handle,
      userId: credential.userId,
      ...(authenticatedProfile?.displayName ? { displayName: authenticatedProfile.displayName } : {}),
      ...(authenticatedProfile?.imageUrl ? { imageUrl: authenticatedProfile.imageUrl } : {}),
      ...(authenticatedProfile?.email ? { email: authenticatedProfile.email } : {}),
      runtimeSlot: authenticatedProfile?.runtimeSlot ?? "primary",
      platformHost: this.getGatewayOrigin(),
      authGeneration: this.authGeneration,
    };
  }

  private replaceCredential(credential: StoredCredential | null): void {
    this.credential = credential;
    this.authGeneration += 1;
  }

  async startDeviceFlow(intent: DeviceAuthIntent = "sign-up"): Promise<Pick<DeviceCodeResponse, "userCode" | "verificationUri" | "expiresIn">> {
    if (this.flowState === "pending" && this.pendingDeviceCode) {
      return this.pendingDeviceCode;
    }
    const fetchFn = this.deps.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(10_000) }));
    const baseUrl = this.getGatewayOrigin();
    const nonce = ++this.flowNonce;
    this.flowFailureReason = undefined;
    let code: DeviceCodeResponse;
    try {
      code = await requestDeviceCode({ fetchFn, baseUrl, ...(this.deps.previewContext ? { nativeRedirect: false } : { redirectUri: this.deps.authRedirectUri }) });
      if (this.deps.previewContext && new URL(code.verificationUri).origin !== this.deps.previewContext.browserOrigin) throw new PreviewPairAuthMismatch(this.deps.previewContext.role);
    } catch (err: unknown) {
      if (nonce !== this.flowNonce) throw new Error("Sign-in request was canceled.");
      throw err;
    }
    if (nonce !== this.flowNonce) throw new Error("Sign-in request was canceled.");
    this.flowState = "pending";
    const verificationUri = new URL(code.verificationUri);
    verificationUri.searchParams.set("mode", intent);
    const pendingDeviceCode = {
      userCode: code.userCode,
      verificationUri: verificationUri.toString(),
      expiresIn: code.expiresIn,
    };
    this.pendingDeviceCode = pendingDeviceCode;

    // Background poll loop; auth:poll reads flowState snapshots.
    void pollForToken({
      fetchFn,
      baseUrl,
      deviceCode: code.deviceCode,
      intervalSeconds: code.interval,
      expiresInSeconds: code.expiresIn,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    })
      .then(async (token) => {
        if (nonce !== this.flowNonce) return;
        // The encrypted credential holds only the secret token + identity; the
        // non-secret display profile lives in the plain profile store.
        let credential: StoredCredential = {
          accessToken: token.accessToken,
          expiresAt: token.expiresAt,
          userId: token.userId,
          handle: token.handle,
        };
        const preview = this.deps.previewContext;
        let runtimeSlot = preview?.runtimeSlot ?? token.runtimeSlot ?? this.profile?.runtimeSlot ?? "primary";
        if (preview) {
          if (token.userId !== preview.actorId || token.runtimeSlot && token.runtimeSlot !== preview.runtimeSlot) throw new PreviewPairAuthMismatch(preview.role);
          if (!token.runtimeSlot) credential = await this.exchangeRuntimeCredential(credential, preview.runtimeSlot);
          assertPreviewPairCredential(preview, credential, runtimeSlot, this.now());
        } else if (!token.runtimeSlot && runtimeSlot !== "primary") {
          try {
            credential = await this.exchangeRuntimeCredential(credential, runtimeSlot);
          } catch (err: unknown) {
            if (nonce !== this.flowNonce) return;
            runtimeSlot = "primary";
            console.warn(
              "[auth] runtime restore failed; using primary:",
              err instanceof Error ? err.name : typeof err,
            );
          }
        }
        if (nonce !== this.flowNonce) return;
        this.replaceCredential(credential);
        const profile: ConnectionProfile = {
          handle: credential.handle,
          userId: token.userId,
          platformHost: baseUrl,
          runtimeSlot,
          ...(preview ? { previewPair: previewPairProfileBinding(preview) } : {}),
          ...(token.displayName ? { displayName: token.displayName } : {}),
          ...(token.imageUrl ? { imageUrl: token.imageUrl } : {}),
          ...(token.email ? { email: token.email } : {}),
        };
        this.profile = profile;
        try {
          if (nonce !== this.flowNonce) return;
          await this.deps.credentialStore.save(credential);
          if (nonce !== this.flowNonce) {
            await this.clearStaleFlowPersistence();
            return;
          }
        } catch (err: unknown) {
          console.warn(
            "[auth] failed to persist credential:",
            err instanceof Error ? err.message : String(err),
          );
        }
        try {
          if (nonce !== this.flowNonce) {
            await this.clearStaleFlowPersistence();
            return;
          }
          await this.deps.saveProfile(profile);
          if (nonce !== this.flowNonce) {
            await this.clearStaleFlowPersistence();
            return;
          }
        } catch (err: unknown) {
          console.warn(
            "[auth] failed to persist profile:",
            err instanceof Error ? err.message : String(err),
          );
        }
        if (nonce !== this.flowNonce) return;
        this.flowState = "authorized";
        this.pendingDeviceCode = null;
        this.deps.onAuthChanged(this.getStatus());
      })
      .catch((err: unknown) => {
        if (nonce !== this.flowNonce) return;
        if (err instanceof PreviewPairAuthMismatch) this.flowFailureReason = "preview_account_mismatch";
        if (err instanceof DeviceFlowError) {
          if (err.code === "denied") this.flowFailureReason = "denied";
          this.flowState = "expired";
          this.pendingDeviceCode = null;
          return;
        }
        console.warn(
          "[auth] device flow failed:",
          err instanceof Error ? err.message : String(err),
        );
        this.flowState = "expired";
        this.pendingDeviceCode = null;
      });

    // Do NOT auto-open the browser. The renderer shows the user code and an
    // explicit "Open approval page" button (shell:open-external) — auto-opening
    // popped a surprise tab on every launch (and on every e2e run, which points
    // at a stub whose verification URL is unroutable).
    return pendingDeviceCode;
  }

  poll(): PollResult {
    if (this.flowState === "authorized" && this.profile) {
      return {
        status: "authorized",
        profile: { handle: this.profile.handle, userId: this.profile.userId },
      };
    }
    if (this.flowState === "expired") return { status: "expired", ...(this.flowFailureReason ? { reason: this.flowFailureReason } : {}) };
    return { status: "pending" };
  }

  private async exchangeRuntimeCredential(
    currentCredential: StoredCredential,
    slot: string,
  ): Promise<StoredCredential> {
    const request = RuntimeSelectionRequestSchema.parse({ slot });
    const endpoint = new URL("/api/auth/runtime-selection", this.deps.runtimeSelectionOrigin);
    const fetchFn = this.deps.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(10_000) }));
    const requestInit = (): RequestInit => ({
      method: "POST",
      headers: {
        authorization: `Bearer ${currentCredential.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(RUNTIME_SELECTION_TIMEOUT_MS),
      redirect: "error",
    });
    let response: Response;
    try {
      response = await fetchFn(endpoint.toString(), requestInit());
    } catch (err: unknown) {
      // The dedicated API hostname can be unreachable on networks where the
      // app hostname still works. Retry only transport failures: an HTTP
      // rejection must never cause credential exchange on another origin.
      if (this.deps.platformHost === this.deps.runtimeSelectionOrigin) throw err;
      const appEndpoint = new URL("/api/auth/runtime-selection", this.deps.platformHost);
      response = await fetchFn(appEndpoint.toString(), requestInit());
    }
    if (response.status === 429) throw new RuntimeTokenRateLimitedError(retryAfterMs(response));
    if (!response.ok) throw new Error("runtime selection rejected");
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > RUNTIME_SELECTION_RESPONSE_LIMIT) {
      throw new Error("runtime selection response too large");
    }
    const text = await readBoundedResponseText(response);
    const replacement = RuntimeSelectionResponseSchema.parse(JSON.parse(text));
    if (replacement.slot !== request.slot || this.deps.previewContext && replacement.handle !== this.deps.previewContext.handle) throw new Error("runtime selection mismatch");
    return {
      accessToken: replacement.accessToken,
      expiresAt: replacement.expiresAt,
      userId: currentCredential.userId,
      handle: replacement.handle,
    };
  }

  /**
   * Mints a credential bound to another of the owner's computers without
   * changing the selected computer and without persisting anything. The
   * Terminal window's credential broker is the only caller (spec 651 FR-003).
   */
  async issueRuntimeToken(slot: string): Promise<{ accessToken: string; expiresAt: number; handle: string }> {
    if (this.deps.previewContext && slot !== this.deps.previewContext.runtimeSlot) throw new Error(RUNTIME_SELECTION_ERROR);
    this.expireCredentialIfNeeded();
    const currentCredential = this.credential;
    if (!currentCredential) throw new Error(RUNTIME_SELECTION_ERROR);
    const generation = this.authGeneration;
    try {
      const issued = await this.exchangeRuntimeCredential(currentCredential, slot);
      // A sign-out or credential replacement during the exchange voids the result.
      if (generation !== this.authGeneration || this.credential !== currentCredential) throw new Error("stale runtime token");
      return { accessToken: issued.accessToken, expiresAt: issued.expiresAt, handle: issued.handle };
    } catch (err: unknown) {
      console.warn("[auth] runtime token issue failed:", err instanceof Error ? err.name : typeof err);
      // The caller paces itself by the platform's own retry delay.
      if (err instanceof RuntimeTokenRateLimitedError) throw err;
      throw new Error(RUNTIME_SELECTION_ERROR);
    }
  }

  async selectRuntime(slot: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || (this.deps.previewContext && slot !== this.deps.previewContext.runtimeSlot)) throw new Error(RUNTIME_SELECTION_ERROR);
    this.expireCredentialIfNeeded();
    const currentCredential = this.credential;
    const currentProfile = this.profile;
    if (!currentCredential) {
      throw new Error(RUNTIME_SELECTION_ERROR);
    }
    const nonce = ++this.flowNonce;
    this.flowFailureReason = undefined;
    const isCurrentSelection = () => (
      nonce === this.flowNonce
      && this.credential === currentCredential
      && this.profile === currentProfile
      && !signal?.aborted
    );

    try {
      const nextCredential = await this.exchangeRuntimeCredential(currentCredential, slot);
      if (!isCurrentSelection()) throw new Error("stale runtime selection");
      const nextProfile: ConnectionProfile = {
        // The credential authenticates the owner; the profile is an optional
        // presentation cache. Never copy another owner's cached identity.
        ...(currentProfile?.userId === currentCredential.userId ? currentProfile : {
          userId: currentCredential.userId,
          platformHost: this.getGatewayOrigin(),
        }),
        handle: nextCredential.handle,
        runtimeSlot: slot,
      };
      await this.runPersistence(async () => {
        if (!isCurrentSelection()) throw new Error("stale runtime selection");
        await this.deps.credentialStore.save(nextCredential);
        if (!isCurrentSelection()) {
          await this.deps.credentialStore.save(currentCredential);
          throw new Error("stale runtime selection");
        }
        try {
          await this.deps.saveProfile(nextProfile);
          if (!isCurrentSelection()) {
            await this.deps.credentialStore.save(currentCredential);
            if (currentProfile) await this.deps.saveProfile(currentProfile);
            else await this.deps.clearProfile();
            throw new Error("stale runtime selection");
          }
        } catch (err: unknown) {
          await this.deps.credentialStore.save(currentCredential).catch((rollbackErr: unknown) => {
            console.warn(
              "[auth] failed to restore credential after runtime switch:",
              rollbackErr instanceof Error ? rollbackErr.name : typeof rollbackErr,
            );
          });
          throw err;
        }
        this.replaceCredential(nextCredential);
        this.profile = nextProfile;
      });
    } catch (err: unknown) {
      console.warn(
        "[auth] runtime switch failed:",
        err instanceof Error ? err.name : typeof err,
      );
      throw new Error(RUNTIME_SELECTION_ERROR);
    }
  }

  async listRuntimeComputers(): Promise<MatrixComputerList> {
    this.expireCredentialIfNeeded();
    const currentCredential = this.credential;
    if (!currentCredential) throw new Error("Runtime computers unavailable");

    const endpoint = new URL("/api/auth/computers", this.deps.platformHost);
    // Spec 2707: this build understands owned computers; older builds never see them.
    endpoint.searchParams.set("include", "owned");
    endpoint.searchParams.set("includeHostedRegion", "1");
    const fetchFn = this.deps.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(10_000) }));
    try {
      const response = await fetchFn(endpoint.toString(), {
        method: "GET",
        headers: { authorization: `Bearer ${currentCredential.accessToken}` },
        signal: AbortSignal.timeout(RUNTIME_SELECTION_TIMEOUT_MS),
      });
      // A 401 means the token was revoked or rotated server-side before the
      // local expiry: drop the session so the renderer returns to sign-in
      // instead of retrying against a dead credential forever.
      if (response.status === 401 && this.credential === currentCredential) {
        await this.expireSession();
        throw new Error("computer inventory unauthorized");
      }
      if (!response.ok) throw new Error("computer inventory rejected");
      const contentLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > RUNTIME_SELECTION_RESPONSE_LIMIT) {
        throw new Error("computer inventory response too large");
      }
      const text = await readBoundedResponseText(response);
      return MatrixComputerListSchema.parse(JSON.parse(text));
    } catch (err: unknown) {
      console.warn(
        "[auth] computer inventory unavailable:",
        err instanceof Error ? err.name : typeof err,
      );
      throw new Error("Runtime computers unavailable");
    }
  }

  /**
   * The renderer saw a 401 (`auth:session-expired`). One request's 401 is a report, not proof: an operation an older
   * platform doesn't know can come back 401 while the token is fine (Visual QA 15:59), and an app newer than its
   * platform must never sign the user out. So ask the platform's own auth check (the computer inventory, which drops
   * the session itself on a real 401); keep the session on success and when the check can't answer. Concurrent
   * reports share one check; a token confirmed valid in the last 30 s is not checked again.
   */
  async confirmSessionExpired(): Promise<void> {
    const credential = this.credential;
    if (!credential) return;
    const now = this.now();
    const confirmed = this.confirmedValid;
    if (confirmed?.credential === credential && now - confirmed.at < SESSION_CONFIRM_TTL_MS) {
      this.noteRejectedWhileValid(credential);
      return;
    }
    // t22n nit: a check that couldn't answer isn't retried on every report.
    if (this.checkUnavailableAt !== null && now - this.checkUnavailableAt < SESSION_CHECK_BACKOFF_MS) return;
    this.sessionCheck ??= (async () => {
      try {
        await this.listRuntimeComputers();
        if (this.credential === credential) {
          this.confirmedValid = { credential, at: this.now() };
          this.checkUnavailableAt = null;
          this.noteRejectedWhileValid(credential);
        }
      } catch (error: unknown) {
        // listRuntimeComputers already dropped the session on a real 401; anything else keeps it until the next report.
        const kept = this.credential === credential;
        if (kept) this.checkUnavailableAt = this.now();
        console.warn("[auth] session check after a renderer 401:", kept ? "kept (check unavailable)" : "expired",
          error instanceof Error ? error.name : typeof error);
      } finally {
        this.sessionCheck = null;
      }
    })();
    return this.sessionCheck;
  }

  /**
   * t22n P2: a renderer 401 that ended with the token still valid. Three within two minutes means the computer keeps
   * refusing a token the platform accepts, so tell the renderer once (it offers 'Sign in again') and start over.
   */
  private noteRejectedWhileValid(credential: StoredCredential): void {
    const now = this.now();
    const prior = this.rejectedWhileValid?.credential === credential ? this.rejectedWhileValid.at : [];
    const at = [...prior.filter((time) => now - time < SESSION_REJECTED_WINDOW_MS), now];
    if (at.length < SESSION_REJECTED_LIMIT) {
      this.rejectedWhileValid = { credential, at };
      return;
    }
    this.rejectedWhileValid = { credential, at: [] };
    this.deps.onSessionRejected?.();
  }

  // The session token expired or the gateway rejected it (401). Drop the
  // credential but KEEP the profile so platformHost/runtime survive for a
  // one-click re-auth, then notify the renderer to show sign-in. Idempotent.
  async expireSession(): Promise<void> {
    if (!this.credential) return;
    this.flowNonce += 1;
    this.replaceCredential(null);
    this.flowState = "idle";
    try {
      await this.runPersistence(() => this.deps.credentialStore.clear());
    } catch (err: unknown) {
      console.warn(
        "[auth] failed to clear expired credential:",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      this.deps.onAuthChanged(this.getStatus());
    }
  }

  async signOut(): Promise<void> {
    this.flowNonce += 1;
    this.pendingDeviceCode = null;
    this.replaceCredential(null);
    this.profile = null;
    this.flowState = "idle";
    this.deps.onAuthChanged(this.getStatus());

    let cleanupError: unknown = null;
    await this.runPersistence(async () => {
      try {
        await this.deps.credentialStore.clear();
      } catch (err: unknown) {
        cleanupError = err;
        console.warn(
          "[auth] failed to clear credential store:",
          err instanceof Error ? err.message : String(err),
        );
      }
      try {
        await this.deps.clearProfile();
      } catch (err: unknown) {
        cleanupError ??= err;
        console.warn(
          "[auth] failed to clear connection profile:",
          err instanceof Error ? err.message : String(err),
        );
      }
    });
    if (cleanupError) throw cleanupError;
  }

  private async clearStaleFlowPersistence(): Promise<void> {
    try {
      await this.deps.credentialStore.clear();
    } catch (err: unknown) {
      console.warn(
        "[auth] failed to clear stale credential after canceled sign-in:",
        err instanceof Error ? err.message : String(err),
      );
    }
    try {
      await this.deps.clearProfile();
    } catch (err: unknown) {
      console.warn(
        "[auth] failed to clear stale profile after canceled sign-in:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private expireCredentialIfNeeded(): void {
    if (!this.isExpired()) return;
    this.flowNonce += 1;
    this.pendingDeviceCode = null;
    this.replaceCredential(null);
    this.flowState = "idle";
    this.deps.onAuthChanged(this.currentStatus());
    void this.runPersistence(() => this.deps.credentialStore.clear()).catch((err: unknown) => {
      console.warn(
        "[auth] failed to clear expired credential:",
        err instanceof Error ? err.message : String(err),
      );
    });
  }
}
