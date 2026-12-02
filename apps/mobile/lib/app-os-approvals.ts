import { Alert } from "react-native";
import { APP_OS_PROMPT_TIMEOUT_MS, APP_OS_SCOPES, appOsScopeSatisfied, type AppOsScope } from "@matrix-os/contracts/app-os";

export interface AppOsApprovalRequest {
  /** One opening of the app. A denial lasts as long as it does. */
  launch: string;
  computer: string;
  app: string;
  /** From the verified app catalog, never from the page. */
  name: string;
  scope: AppOsScope;
  installation: string;
  /** Aborts when the asking document is gone. */
  signal: AbortSignal;
  grant(): Promise<void>;
}
export type AppOsApprovalOutcome = "granted" | "denied" | "unavailable";
type Ask = (request: Pick<AppOsApprovalRequest, "name" | "scope">) => Promise<boolean>;

interface Entry {
  request: AppOsApprovalRequest;
  waiters: Map<AppOsApprovalRequest, (outcome: AppOsApprovalOutcome) => void>;
  shown: boolean;
  finished: boolean;
  timer: ReturnType<typeof setTimeout>;
  ended: Promise<false>;
  end(): void;
}

const MAX_WAITERS = 64;
const MAX_DENIED_LAUNCHES = 64;

/**
 * Asks the owner for risky scopes, one prompt at a time. Requests for the same
 * computer, app, scope and installation share a prompt.
 */
export function createAppOsApprovals({ ask, timeoutMs = APP_OS_PROMPT_TIMEOUT_MS }: { ask: Ask; timeoutMs?: number }) {
  const entries: Entry[] = [];
  const denied = new Map<string, Set<AppOsScope>>();
  let running = false;

  function rememberDenial({ launch, scope }: AppOsApprovalRequest): void {
    denied.set(launch, (denied.get(launch) ?? new Set<AppOsScope>()).add(scope));
    if (denied.size > MAX_DENIED_LAUNCHES) denied.delete(denied.keys().next().value!);
  }

  function finish(entry: Entry, outcome: AppOsApprovalOutcome): void {
    if (entry.finished) return;
    entry.finished = true;
    clearTimeout(entry.timer);
    entries.splice(entries.indexOf(entry), 1);
    for (const [request, resolve] of entry.waiters) {
      if (outcome === "denied" && entry.shown) rememberDenial(request);
      resolve(outcome);
    }
    entry.waiters.clear();
    entry.end();
  }

  function sameApp(a: AppOsApprovalRequest, b: AppOsApprovalRequest): boolean {
    return a.computer === b.computer && a.app === b.app && a.installation === b.installation;
  }

  function createEntry(request: AppOsApprovalRequest): Entry {
    let end!: () => void;
    const ended = new Promise<false>((resolve) => { end = () => resolve(false); });
    const entry: Entry = {
      request, waiters: new Map(), shown: false, finished: false, ended, end,
      timer: setTimeout(() => finish(entry, "denied"), timeoutMs),
    };
    entries.push(entry);
    return entry;
  }

  async function show(entry: Entry): Promise<void> {
    entry.shown = true;
    const answer = ask(entry.request).catch((error: unknown) => {
      console.warn("[app-os] prompt unavailable", error instanceof Error ? error.name : "UnknownError");
      return false;
    });
    const allowed = await Promise.race([answer, entry.ended]);
    if (entry.finished) {
      // A native alert cannot be closed from code. Let the owner answer it
      // before the next one, but not forever: Android can drop it silently.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([answer, new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
      clearTimeout(timer);
      return;
    }
    if (!allowed) { finish(entry, "denied"); return; }
    clearTimeout(entry.timer);
    try {
      // Someone still waiting sends it; the document that asked first may be gone.
      await entry.waiters.keys().next().value!.grant();
    } catch (error: unknown) {
      console.warn("[app-os] approval was not stored", error instanceof Error ? error.name : "UnknownError");
      finish(entry, "unavailable");
      return;
    }
    for (const other of [...entries]) {
      if (sameApp(other.request, entry.request) && appOsScopeSatisfied([entry.request.scope], other.request.scope)) finish(other, "granted");
    }
  }

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    for (let entry = entries[0]; entry; entry = entries[0]) await show(entry);
    running = false;
  }

  return {
    request(request: AppOsApprovalRequest): Promise<AppOsApprovalOutcome> {
      if (request.signal.aborted || denied.get(request.launch)?.has(request.scope)) return Promise.resolve("denied");
      const waiting = entries.reduce((total, entry) => total + entry.waiters.size, 0);
      if (APP_OS_SCOPES[request.scope].tier !== "risky" || waiting >= MAX_WAITERS) return Promise.resolve("unavailable");
      return new Promise((resolve) => {
        const entry = entries.find((candidate) => sameApp(candidate.request, request) && candidate.request.scope === request.scope)
          ?? createEntry(request);
        const leave = () => {
          if (!entry.waiters.delete(request)) return;
          resolve("denied");
          if (entry.waiters.size === 0) finish(entry, "denied");
        };
        request.signal.addEventListener("abort", leave, { once: true });
        entry.waiters.set(request, (outcome) => { request.signal.removeEventListener("abort", leave); resolve(outcome); });
        void run();
      });
    },
    /** The app was closed: it may ask again when it is reopened. */
    closeLaunch(launch: string): void { denied.delete(launch); },
  };
}
export type AppOsApprovals = ReturnType<typeof createAppOsApprovals>;

/** An installed name is the app author's text: keep it on one short line. */
export function appPermissionName(name: string): string {
  const clean = name.replace(/[\s\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 79)}…` : clean || "This app";
}

export function askAppOsApproval({ name, scope }: Pick<AppOsApprovalRequest, "name" | "scope">): Promise<boolean> {
  const { title, warning } = APP_OS_SCOPES[scope];
  return new Promise((resolve) => {
    Alert.alert(`Allow ${appPermissionName(name)}?`, `${title}\n\n${warning}`, [
      { text: "Don't allow", style: "cancel", isPreferred: true, onPress: () => resolve(false) },
      { text: "Allow", onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

/** Shared by every open app, so two apps never prompt at once. */
export const appOsApprovals = createAppOsApprovals({ ask: askAppOsApproval });
