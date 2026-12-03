// Reads the layout Herdr keeps on each ssh machine (spec 2720): the core
// document `herdr-app` there. A `doc` event or a machine change triggers a
// read, and a 60 s check is the safety net. One validated layout is kept per
// machine, and only a new version or state is announced. Nothing is written.
import { z } from "zod/v4";
import type { HerdrLayout } from "../../shared/herdr-layouts";
import { LOCAL_MACHINES_MAX, type LocalMachine } from "../../shared/local-terminals";
import { describeError } from "./describe-error";
import { HcCallError, HcProtocolError, type HcConnection } from "./hc-client";
import { parseHerdrDoc } from "./herdr-layout-doc";

export const HERDR_DOC = "herdr-app";
const DOC_TIMEOUT_MS = 5_000;
const CHECK_MS = 60_000;
/** The longest `start()` waits: one slow machine must not hold back the others. */
const ANSWER_MS = 1_500;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;
/** The core connection holds 64 pending calls, which the person's own actions share. */
const READS_MAX = 8;

const DocSchema = z.object({ value: z.unknown(), version: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });

interface Run {
  /** Settles when `start()` can answer. */
  answered: Promise<void>;
  wait: ReturnType<typeof setTimeout> | null;
}

/** One machine under its name. Replaced, never reused, when the name goes to another machine. */
interface Entry {
  machine: LocalMachine;
  /** Null until its first read settles. */
  layout: HerdrLayout | null;
  /** The read in flight, if any; `again` when something changed during it. */
  reading: Promise<void> | null;
  again: boolean;
  retry: ReturnType<typeof setTimeout> | null;
  retryDelay: number;
}

/** A name can be removed and given to another machine; its core's id tells, else its target. */
function sameMachine(left: LocalMachine, right: LocalMachine): boolean {
  if (left.name !== right.name) return false;
  return left.coreId && right.coreId ? left.coreId === right.coreId : left.target === right.target;
}

export interface HerdrLayoutsOptions {
  ensure(): Promise<HcConnection>;
  machines(): Promise<LocalMachine[]>;
  onChange(layout: HerdrLayout): void;
}

export function createHerdrLayouts(options: HerdrLayoutsOptions) {
  // Bounded: one entry per listed machine, at most LOCAL_MACHINES_MAX; each listing drops the rest.
  const entries = new Map<string, Entry>();
  /** The current run, null when stopped. Work that outlives its run sees another one here. */
  let run: Run | null = null;
  /** True until `start()` answers, which carries every layout so far; later ones are announced. */
  let quiet = true;
  let check: ReturnType<typeof setInterval> | null = null;
  let listing: Promise<void> | null = null;
  let listAgain = false;
  /** The next listing also reads the machines it finds unchanged. */
  let checkAll = false;
  /** `doc.get` reads in flight, also those of an earlier run: at most READS_MAX. */
  let reads = 0;
  // Reads waiting for one of those to end. Bounded: one per entry, and a forgotten entry leaves at once.
  const waiting = new Map<Entry, (turn: boolean) => void>();

  const isCurrent = (entry: Entry) => entries.get(entry.machine.name) === entry;
  const layouts = () => [...entries.values()].flatMap((entry) => entry.layout ?? []);

  const clearRetry = (entry: Entry) => {
    if (entry.retry) clearTimeout(entry.retry);
    entry.retry = null;
  };

  const publish = (entry: Entry, next: Omit<HerdrLayout, "machine">) => {
    if (entry.layout?.state === next.state && entry.layout.version === next.version) return;
    entry.layout = { machine: entry.machine.name, ...next };
    if (quiet) return;
    try {
      options.onChange(entry.layout);
    } catch (error: unknown) {
      console.warn("[local-terminals] layout listener failed:", describeError(error));
    }
  };

  /** Its last layout stays visible; one never read has no spaces. */
  const publishOffline = (entry: Entry) =>
    publish(entry, { state: "offline", version: entry.layout?.version ?? 0, spaces: entry.layout?.spaces ?? [] });

  /** False when the machine was forgotten while it waited. */
  const takeTurn = async (entry: Entry): Promise<boolean> => {
    if (reads >= READS_MAX) return new Promise((resolve) => { waiting.set(entry, resolve); });
    reads += 1;
    return true;
  };

  /** Hands the turn to the read that has waited longest. */
  const endTurn = () => {
    const [next] = waiting;
    if (!next) { reads -= 1; return; }
    waiting.delete(next[0]);
    next[1](true);
  };

  /** The layout stored there now, or null if it was not read. */
  const fetchLayout = async (entry: Entry): Promise<Omit<HerdrLayout, "machine"> | null> => {
    const { name } = entry.machine;
    if (!(await takeTurn(entry))) return null;
    try {
      if (!isCurrent(entry) || entry.machine.state !== "connected") return null;
      const core = await options.ensure();
      if (!isCurrent(entry)) return null;
      const doc = DocSchema.safeParse(await core.call("doc.get", { name: HERDR_DOC, on: name }, DOC_TIMEOUT_MS));
      // Not the Zod error: nothing the machine sent belongs in the log.
      if (!doc.success) throw new HcProtocolError();
      return { ...parseHerdrDoc(name, doc.data.value), version: doc.data.version };
    } catch (error: unknown) {
      // A core too old for `doc.*` has no layout to mirror; the 60 s check sees its update.
      if (error instanceof HcCallError && error.kind === "needs_update") return { state: "none", version: 0, spaces: [] };
      if (isCurrent(entry)) console.warn("[local-terminals] layout read failed:", describeError(error));
      return null;
    } finally {
      endTurn();
    }
  };

  const readOnce = async (entry: Entry) => {
    const next = await fetchLayout(entry);
    // A listing on its way may say the name is another machine's now. Its own caller handles a failure.
    while (listing && isCurrent(entry)) await Promise.allSettled([listing]);
    if (!isCurrent(entry) || entry.machine.state !== "connected") return;
    if (next) {
      entry.retryDelay = RETRY_MIN_MS;
      publish(entry, next);
      return;
    }
    entry.retry = setTimeout(() => { entry.retry = null; read(entry); }, entry.retryDelay);
    entry.retryDelay = Math.min(entry.retryDelay * 2, RETRY_MAX_MS);
    publishOffline(entry);
  };

  /** Reads now, or once more after the read in flight. */
  function read(entry: Entry): void {
    if (entry.reading) { entry.again = true; return; }
    clearRetry(entry);
    entry.again = false;
    entry.reading = readOnce(entry).then(() => {
      entry.reading = null;
      if (entry.again && isCurrent(entry)) read(entry);
    });
  }

  const forget = (entry: Entry) => {
    clearRetry(entry);
    entries.delete(entry.machine.name);
    waiting.get(entry)?.(false);
    waiting.delete(entry);
  };

  /** Announcing can run a listener that calls `stop()`; nothing is adopted after that. */
  const adopt = (current: typeof run, machines: LocalMachine[], all: boolean) => {
    const listed = new Map(machines.slice(0, LOCAL_MACHINES_MAX).map((machine) => [machine.name, machine]));
    for (const entry of [...entries.values()]) if (!listed.has(entry.machine.name)) forget(entry);
    for (const machine of listed.values()) {
      const known = entries.get(machine.name);
      const same = known !== undefined && sameMachine(known.machine, machine);
      if (known && !same) forget(known);
      const entry: Entry = same ? known : { machine, layout: null, reading: null, again: false, retry: null, retryDelay: RETRY_MIN_MS };
      const wasConnected = same && known.machine.state === "connected";
      // An unreachable machine may be listed without its core's id; keep the one it had.
      entry.machine = { ...machine, coreId: machine.coreId ?? entry.machine.coreId };
      entries.set(machine.name, entry);
      if (machine.state !== "connected") {
        clearRetry(entry);
        entry.retryDelay = RETRY_MIN_MS;
        entry.again = false;
        publishOffline(entry);
        if (run !== current) return;
        continue;
      }
      // The window must not keep showing the other machine's panes during the read.
      if (known && !same) publishOffline(entry);
      if (run !== current) return;
      if (!wasConnected || (all && !entry.reading && !entry.retry)) read(entry);
    }
  };

  const listOnce = async (current: typeof run) => {
    await options.ensure();
    if (run !== current) return;
    const machines = await options.machines();
    if (run !== current) return;
    const all = checkAll;
    checkAll = false;
    adopt(current, machines, all);
  };

  const list = async (current: typeof run) => {
    try {
      do {
        listAgain = false;
        try {
          await listOnce(current);
        } catch (error: unknown) {
          if (run !== current || !listAgain) throw error;
          console.warn("[local-terminals] layout machines failed:", describeError(error));
        }
      } while (run === current && listAgain);
    } finally {
      // In the same step as the last look at `listAgain`, so a change is never noted on a listing that has ended.
      if (run === current) listing = null;
    }
  };

  /** Lists the machines, or once more after the listing in flight. */
  const relist = (): Promise<void> => {
    if (listing) { listAgain = true; return listing; }
    listing = list(run);
    return listing;
  };

  const relistLater = () => {
    if (!run) return;
    relist().catch((error: unknown) => console.warn("[local-terminals] layout machines failed:", describeError(error)));
  };

  const stop = () => {
    if (run?.wait) clearTimeout(run.wait);
    run = null;
    if (check) clearInterval(check);
    check = null;
    listing = null;
    listAgain = false;
    checkAll = false;
    quiet = true;
    for (const entry of [...entries.values()]) forget(entry);
  };

  /** Lists the machines and waits for each one's first read. */
  const firstReads = async (current: Run) => {
    try {
      await relist();
    } catch (error: unknown) {
      // Already answered, so nobody hears of it: the 60 s check lists them again.
      if (run === current && !quiet) {
        console.warn("[local-terminals] layout machines failed:", describeError(error));
        return;
      }
      if (run === current) stop();
      throw error;
    }
    if (run !== current) return;
    await Promise.all([...entries.values()].map((entry) => entry.reading));
  };

  const begin = (current: Run): Promise<void> => new Promise((resolve, reject) => {
    current.wait = setTimeout(resolve, ANSWER_MS);
    check = setInterval(() => { checkAll = true; relistLater(); }, CHECK_MS);
    firstReads(current).then(resolve, reject).finally(() => { if (current.wait) clearTimeout(current.wait); });
  });

  return {
    /** Reads every connected machine, if not already running, and gives the layouts known within 1.5 s. */
    async start(): Promise<HerdrLayout[]> {
      let current = run;
      if (!current) {
        current = { answered: Promise.resolve(), wait: null };
        run = current;
        current.answered = begin(current);
      }
      await current.answered;
      if (run !== current) return [];
      quiet = false;
      return layouts();
    },
    /** Forgets every layout; results still on their way are ignored. */
    stop,
    /** The machine's Herdr document changed. */
    docChanged(name: string): void {
      const entry = entries.get(name);
      if (!entry) return;
      if (entry.machine.state === "connected") read(entry);
      // It can report a change, so it is back: list it again.
      else relistLater();
    },
    /** Machines were added, removed or connected: reads the new and reconnected ones. */
    machinesChanged: relistLater,
    /** Changes may have gone unreported: lists the machines and reads every connected one. */
    refresh(): void {
      relistLater();
      for (const entry of entries.values()) if (entry.machine.state === "connected") read(entry);
    },
  };
}

export type HerdrLayouts = ReturnType<typeof createHerdrLayouts>;
