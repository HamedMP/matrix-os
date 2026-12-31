/**
 * Per-attachment terminal input admission.
 *
 * Every terminal client frame used to run the full workspace/project admission
 * (runtime workspace listing, project coordinator lock, Postgres scope read),
 * adding tens of milliseconds to each keystroke. Instead one attachment admits
 * once and keeps a revocable hold:
 *
 * - Project cutover: the project fence revokes holds under its coordinator lock
 *   before inspecting the inventory. Revocation is synchronous and frames are
 *   forwarded synchronously after the validity check, so no frame admitted by a
 *   revoked hold reaches the runtime; the next frame awaits a fresh admission,
 *   which queues behind the fence and is refused once the project is fenced.
 * - Every other change (workspace deletion, lifecycle changes outside the fence)
 *   is caught by a re-check at most every `recheckIntervalMs` while frames flow,
 *   run in the background. A refused re-check stops forwarding and reports
 *   denial so the socket closes with the generic error. After `maxAgeMs` without
 *   a re-check (an idle attachment), the next frame awaits a fresh admission.
 * - When no hold can be taken (unsupported, or the fence's hold table is full),
 *   the attachment falls back to the full admission on every frame.
 */
export interface TerminalInputAdmissionHold {
  release(): void;
}

export interface TerminalInputAdmission {
  /** Forward one frame. Rejects when a required fresh admission is refused. */
  run(forward: () => void | Promise<void>): Promise<void>;
  /** Start the first admission in the background (at attach). */
  prime(): void;
  close(): void;
}

interface Current {
  hold: TerminalInputAdmissionHold;
  admittedAt: number;
  revoked: boolean;
}

/** Fresh admissions retried when a hold is revoked while being installed. */
const MAX_ADMISSION_ATTEMPTS = 3;

export function createTerminalInputAdmission(options: {
  /** Admit and register a revocable hold; null means the admission cannot be held. */
  hold(onRevoked: () => void): Promise<TerminalInputAdmissionHold | null>;
  /** Per-frame admission used only when holds are unsupported. */
  admitOnce<T>(operation: () => Promise<T>): Promise<T>;
  onDenied(error: unknown): void;
  recheckIntervalMs?: number;
  maxAgeMs?: number;
  now?: () => number;
}): TerminalInputAdmission {
  const recheckIntervalMs = options.recheckIntervalMs ?? 5_000;
  const maxAgeMs = options.maxAgeMs ?? 15_000;
  const now = options.now ?? Date.now;
  let current: Current | null = null;
  let pending: Promise<Current | null> | null = null;
  let refreshing = false;
  let perFrame = false;
  let denied = false;
  let closed = false;

  /** No revocable hold is available: admit every frame through the full check. */
  function admitPerFrame(): void {
    perFrame = true;
    const previous = current;
    current = null;
    previous?.hold.release();
  }

  function install(next: Current): void {
    const previous = current;
    current = next;
    if (previous && previous !== next) previous.hold.release();
  }

  async function admit(): Promise<Current | null> {
    const entry: Current = { hold: { release() {} }, admittedAt: 0, revoked: false };
    const hold = await options.hold(() => {
      entry.revoked = true;
      if (current === entry) current = null;
    });
    if (hold === null) return null;
    entry.hold = hold;
    entry.admittedAt = now();
    return entry;
  }

  function acquire(): Promise<Current | null> {
    if (!pending) {
      pending = admit().finally(() => { pending = null; });
    }
    return pending;
  }

  /** Await an admission; a hold revoked before it is used is retried. */
  async function admitFresh(): Promise<Current | null> {
    for (let attempt = 0; attempt < MAX_ADMISSION_ATTEMPTS; attempt += 1) {
      const next = await acquire();
      if (closed || denied) {
        next?.hold.release();
        return null;
      }
      if (next === null) {
        admitPerFrame();
        return null;
      }
      if (!next.revoked) {
        install(next);
        return next;
      }
      next.hold.release();
    }
    throw new Error("Terminal input admission kept being revoked");
  }

  function refreshInBackground(): void {
    if (refreshing || pending) return;
    refreshing = true;
    void admit().then((next) => {
      if (closed || denied) {
        next?.hold.release();
        return;
      }
      if (next === null) {
        // Admitted but not holdable (the fence's hold table is full): keep the
        // terminal open and check each frame instead.
        admitPerFrame();
        return;
      }
      if (next.revoked) {
        next.hold.release();
        return;
      }
      install(next);
    }, (error: unknown) => {
      if (closed || denied) return;
      denied = true;
      const previous = current;
      current = null;
      previous?.hold.release();
      options.onDenied(error);
    }).finally(() => { refreshing = false; });
  }

  async function run(forward: () => void | Promise<void>): Promise<void> {
    if (closed || denied) return;
    if (perFrame) {
      await options.admitOnce(async () => { if (!closed && !denied) await forward(); });
      return;
    }
    let entry = current;
    if (!entry || now() - entry.admittedAt >= maxAgeMs) {
      entry = await admitFresh();
      if (closed || denied) return;
      if (!entry) {
        if (perFrame) await options.admitOnce(async () => { if (!closed && !denied) await forward(); });
        return;
      }
    } else if (now() - entry.admittedAt >= recheckIntervalMs) {
      refreshInBackground();
    }
    // Validity is checked and the frame forwarded without an intervening await.
    if (entry.revoked || current !== entry) return run(forward);
    await forward();
  }

  return {
    run,
    prime() {
      if (closed || current || pending) return;
      admitFresh().catch((error: unknown) => {
        if (closed || denied) return;
        denied = true;
        options.onDenied(error);
      });
    },
    close() {
      closed = true;
      const previous = current;
      current = null;
      previous?.hold.release();
    },
  };
}
