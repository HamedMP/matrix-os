// The layout Herdr keeps on each ssh machine (spec 2720), as the trusted core
// reads it. Asked for once, then pushed one machine at a time.
import { useEffect, useRef, useState } from "react";
import { invoke, onEvent } from "../../lib/operator";
import { LOCAL_MACHINES_MAX, type LocalMachine } from "../../../../shared/local-terminals";
import type { HerdrLayout } from "../../../../shared/herdr-layouts";

const RETRY_MS = 5_000;

/** Each machine's newest layout: `changed` ones replace theirs. Past the machine limit the oldest go. */
function withLayouts(current: readonly HerdrLayout[], changed: readonly HerdrLayout[]): readonly HerdrLayout[] {
  if (changed.length === 0) return current;
  const names = new Set(changed.map((layout) => layout.machine));
  return [...current.filter((layout) => !names.has(layout.machine)), ...changed].slice(-LOCAL_MACHINES_MAX);
}

export function useHerdrLayouts(options: {
  /** The local terminals are ready; the layouts are asked for each time they become so. */
  ready: boolean;
  /** The ssh machines, once listed. */
  machines: readonly LocalMachine[] | null;
}): { layouts: readonly HerdrLayout[] } {
  const { ready, machines } = options;
  const [layouts, setLayouts] = useState<readonly HerdrLayout[]>([]);
  const [attempt, setAttempt] = useState({ count: 0, failed: false });

  useEffect(() => {
    let current = true;
    // A pushed layout is newer than the answer, whichever arrives first. At most one name per machine.
    const pushed = new Set<string>();
    const stop = onEvent("local-terminal:layouts-changed", ({ layout }) => {
      pushed.add(layout.machine);
      setLayouts((known) => withLayouts(known, [layout]));
    });
    const askAgain = () => setAttempt((last) => ({ ...last, failed: true }));
    if (ready) {
      invoke("local-terminal:layouts", {}).then((result) => {
        if (!current) return;
        if (result.status === "ready") setLayouts((known) => withLayouts(known, result.layouts.filter((layout) => !pushed.has(layout.machine))));
        else if (result.status === "unavailable") askAgain();
      }, (error: unknown) => {
        if (!current) return;
        console.warn("[terminal-window] layouts unavailable:", error instanceof Error ? error.name : "UnknownError");
        askAgain();
      });
    }
    return () => { current = false; stop(); };
  }, [attempt.count, ready]);
  useEffect(() => {
    if (!ready || !attempt.failed) return;
    const timer = setTimeout(() => setAttempt((last) => ({ count: last.count + 1, failed: false })), RETRY_MS);
    return () => clearTimeout(timer);
  }, [attempt.failed, ready]);

  // A layout goes when its machine leaves the list. One pushed before its machine is listed stays.
  // One that joins the list is asked for: main announces nothing for a machine it never saw leave.
  const listed = useRef<readonly string[] | null>(null);
  useEffect(() => {
    if (!machines) return;
    const names = new Set(machines.map((machine) => machine.name));
    const before = listed.current;
    listed.current = [...names];
    if (!before) return;
    const left = new Set(before.filter((name) => !names.has(name)));
    if (left.size > 0) setLayouts((known) => known.filter((layout) => !left.has(layout.machine)));
    if (listed.current.some((name) => !before.includes(name))) setAttempt((last) => ({ count: last.count + 1, failed: false }));
  }, [machines]);

  return { layouts };
}
