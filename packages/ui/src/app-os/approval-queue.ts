import { AppOsError, appOsScopeSatisfied, isAppOsRiskyScope, type AppOsGrantRequest, type AppOsScope } from "@matrix-os/contracts/app-os";

export type ApprovalOutcome = "granted" | "denied";
export interface AppPermissionAsk {
  app: string;
  /** Described by the gateway together with the installation, never taken from the app. */
  name: string;
  scope: AppOsScope;
  /** Aborts when the answer no longer matters. The host then closes the prompt. */
  signal: AbortSignal;
}
export interface ApprovalRequest {
  /** The app window. A denial lasts as long as it does, across reloads of the document. */
  viewerId: string;
  /** The loaded document that waits for the answer. */
  documentId: string;
  app: string;
  name: string;
  scope: AppOsScope;
  /** From `approval_required`. The approval reaches this installation only. */
  installation: string;
  /** `mark()` from before the refused request went out. A matching approval saved since then answers this one. */
  since: number;
}
export interface ApprovalQueue {
  /** Names this moment, for `since`. */
  mark(): number;
  /** Rejects when the approval could not be saved. */
  request(request: ApprovalRequest): Promise<ApprovalOutcome>;
  /** The app document closed or reloaded. Its requests end as denied. */
  disposeDocument(id: string): void;
  /** The app window closed or shows another app. The next one may ask again. */
  forgetViewer(id: string): void;
}

interface Waiter { viewerId: string; documentId: string; resolve(outcome: ApprovalOutcome): void; reject(error: Error): void }
interface Entry extends AppOsGrantRequest { name: string; waiters: Set<Waiter>; abort: AbortController }

/** Far above what open documents can wait for. Beyond it a request is denied. */
const MAX_WAITERS = 512;
const MAX_VIEWERS = 256;
const MAX_DENIALS_PER_VIEWER = 64;
/** Saved approvals kept for refusals still on their way. */
const MAX_SAVED = 256;

const questionOf = ({ app, scope, installation }: AppOsGrantRequest) => JSON.stringify([app, scope, installation]);

/** Adds to the end, and drops the oldest over the limit. */
function keepLatest<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value!);
}

/**
 * Asks the owner for risky scopes, one prompt at a time. Requests of one
 * installed app for one scope share a prompt, whichever window they come from.
 */
export function createApprovalQueue({ ask, grant, timeoutMs }: {
  ask(request: AppPermissionAsk): Promise<boolean>;
  /** Rejects with `AppOsError` `conflict` when the app was replaced since it asked. */
  grant(request: AppOsGrantRequest): Promise<void>;
  timeoutMs: number;
}): ApprovalQueue {
  const entries: Entry[] = [];
  const denials = new Map<string, Map<string, true>>();
  const saved = new Map<string, AppOsGrantRequest & { at: number }>();
  let saves = 0;
  let running = false;

  function remove(entry: Entry): void {
    const index = entries.indexOf(entry);
    if (index >= 0) entries.splice(index, 1);
  }
  function settle(entry: Entry, outcome: ApprovalOutcome): void {
    remove(entry);
    for (const { viewerId, resolve } of entry.waiters) {
      if (outcome === "denied") {
        const denied = denials.get(viewerId) ?? new Map<string, true>();
        keepLatest(denied, questionOf(entry), true, MAX_DENIALS_PER_VIEWER);
        keepLatest(denials, viewerId, denied, MAX_VIEWERS);
      }
      resolve(outcome);
    }
    entry.waiters.clear();
  }

  /** The owner's answer, or false once it is too late or nobody waits for it. */
  function answer({ app, name, scope, abort }: Entry): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      abort.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(false); }, { once: true });
      ask({ app, name, scope, signal: abort.signal }).then(resolve, reject).finally(() => clearTimeout(timer));
    });
  }

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    for (let entry = entries[0]; entry; entry = entries[0]) {
      const { app, scope, installation } = entry;
      try {
        if (!await answer(entry)) { settle(entry, "denied"); continue; }
        await grant({ app, scope, installation });
        keepLatest(saved, questionOf(entry), { app, scope, installation, at: ++saves }, MAX_SAVED);
        for (const other of [...entries]) {
          if (other.app === app && other.installation === installation && appOsScopeSatisfied([scope], other.scope)) settle(other, "granted");
        }
      } catch (error: unknown) {
        // Nothing was stored, and the app that is installed now has to ask for itself.
        if (error instanceof AppOsError && error.code === "conflict") { settle(entry, "denied"); continue; }
        console.warn("[app-os] approval unavailable", error instanceof Error ? error.name : "UnknownError");
        remove(entry);
        for (const waiter of entry.waiters) waiter.reject(new Error("Approval unavailable"));
        entry.waiters.clear();
      }
    }
    running = false;
  }

  return {
    mark: () => saves,
    request({ viewerId, documentId, name, app, scope, installation, since }) {
      // Nobody is asked about an ordinary scope.
      if (!isAppOsRiskyScope(scope)) return Promise.resolve("denied");
      const wanted = { app, scope, installation };
      if ([...saved.values()].some((grant) => grant.at > since && grant.app === app && grant.installation === installation
        && appOsScopeSatisfied([grant.scope], scope))) return Promise.resolve("granted");
      const question = questionOf(wanted);
      const waiting = entries.reduce((total, entry) => total + entry.waiters.size, 0);
      if (denials.get(viewerId)?.has(question) || waiting >= MAX_WAITERS) {
        return Promise.resolve("denied");
      }
      return new Promise((resolve, reject) => {
        let entry = entries.find((candidate) => questionOf(candidate) === question && !candidate.abort.signal.aborted);
        if (!entry) {
          entry = { ...wanted, name, waiters: new Set(), abort: new AbortController() };
          entries.push(entry);
        }
        entry.waiters.add({ viewerId, documentId, resolve, reject });
        void run();
      });
    },
    disposeDocument(id) {
      for (const entry of [...entries]) {
        for (const waiter of entry.waiters) {
          if (waiter.documentId !== id) continue;
          entry.waiters.delete(waiter);
          waiter.resolve("denied");
        }
        if (entry.waiters.size > 0) continue;
        entry.abort.abort();
        // The shown prompt leaves the list in `run`, which then moves to the next one.
        if (entry !== entries[0]) remove(entry);
      }
    },
    forgetViewer(id) { denials.delete(id); },
  };
}
