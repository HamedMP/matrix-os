import { APP_OS_SCOPES, appOsScopeSatisfied, type AppOsGrantRequest, type AppOsScope } from "@matrix-os/contracts/app-os";

export type ApprovalOutcome = "granted" | "denied";
export interface AppPermissionAsk {
  app: string;
  /** From the host's app catalog, never from the app. */
  name: string;
  scope: AppOsScope;
  /** Aborts when the answer no longer matters. The host then closes the prompt. */
  signal: AbortSignal;
}
export interface ApprovalQueue {
  /** Rejects when the approval could not be saved. */
  request(documentId: string, app: string, name: string, scope: AppOsScope): Promise<ApprovalOutcome>;
  /** The app document closed or reloaded. Its requests end as denied and its denials are forgotten. */
  disposeDocument(id: string): void;
}

interface Waiter { documentId: string; resolve(outcome: ApprovalOutcome): void; reject(error: Error): void }
interface Entry { app: string; name: string; scope: AppOsScope; waiters: Set<Waiter>; abort: AbortController }

/** Far above what open documents can wait for. Beyond it a request is denied. */
const MAX_WAITERS = 512;
const MAX_DENIED_DOCUMENTS = 256;

/**
 * Asks the owner for risky scopes, one prompt at a time. Requests of one app
 * for one scope share a prompt, whichever window they come from.
 */
export function createApprovalQueue({ ask, grant, timeoutMs }: {
  ask(request: AppPermissionAsk): Promise<boolean>;
  grant(request: AppOsGrantRequest): Promise<void>;
  timeoutMs: number;
}): ApprovalQueue {
  const entries: Entry[] = [];
  const denied = new Map<string, Set<AppOsScope>>();
  let running = false;

  function remove(entry: Entry): void {
    const index = entries.indexOf(entry);
    if (index >= 0) entries.splice(index, 1);
  }
  function settle(entry: Entry, outcome: ApprovalOutcome): void {
    remove(entry);
    for (const waiter of entry.waiters) {
      if (outcome === "denied") rememberDenial(waiter.documentId, entry.scope);
      waiter.resolve(outcome);
    }
    entry.waiters.clear();
  }
  function rememberDenial(documentId: string, scope: AppOsScope): void {
    const scopes = denied.get(documentId) ?? new Set<AppOsScope>();
    scopes.add(scope);
    denied.delete(documentId);
    denied.set(documentId, scopes);
    if (denied.size > MAX_DENIED_DOCUMENTS) denied.delete(denied.keys().next().value!);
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
      try {
        if (!await answer(entry)) { settle(entry, "denied"); continue; }
        await grant({ app: entry.app, scope: entry.scope });
        for (const other of [...entries]) {
          if (other.app === entry.app && appOsScopeSatisfied([entry.scope], other.scope)) settle(other, "granted");
        }
      } catch (error: unknown) {
        console.warn("[app-os] approval unavailable", error instanceof Error ? error.name : "UnknownError");
        remove(entry);
        for (const waiter of entry.waiters) waiter.reject(new Error("Approval unavailable"));
        entry.waiters.clear();
      }
    }
    running = false;
  }

  return {
    request(documentId, app, name, scope) {
      const waiting = entries.reduce((total, entry) => total + entry.waiters.size, 0);
      if (APP_OS_SCOPES[scope].tier !== "risky" || denied.get(documentId)?.has(scope) || waiting >= MAX_WAITERS) {
        return Promise.resolve("denied");
      }
      return new Promise((resolve, reject) => {
        let entry = entries.find((candidate) => candidate.app === app && candidate.scope === scope && !candidate.abort.signal.aborted);
        if (!entry) {
          entry = { app, name, scope, waiters: new Set(), abort: new AbortController() };
          entries.push(entry);
        }
        entry.waiters.add({ documentId, resolve, reject });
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
      denied.delete(id);
    },
  };
}
