import { randomUUID } from "node:crypto";
import { SHARED_BROWSER_INPUT_KEYS, SHARED_BROWSER_INPUT_MODIFIERS, type SharedBrowserBrokerAction } from "@matrix-os/contracts";
import { LIVE_CONTROL_LIMITS } from "@matrix-os/contracts/live-control";
import { SharedBrowserError, type SharedBrowserBinding, type SharedBrowserBroker } from "../shared-browser/broker.js";
import { LiveScreenError, type LiveScreen, type ScreenCommand } from "./screen.js";

type Modifier = (typeof SHARED_BROWSER_INPUT_MODIFIERS)[number];
const MODIFIERS = new Set<string>(SHARED_BROWSER_INPUT_MODIFIERS);
const NAMED_KEYS = new Set<string>(SHARED_BROWSER_INPUT_KEYS);

function translate(error: unknown): never {
  if (error instanceof LiveScreenError) throw error;
  if (!(error instanceof SharedBrowserError)) throw error;
  if (error.code === "browser_busy") throw new LiveScreenError("busy");
  if (error.code === "observe_again" || error.code === "browser_changed") throw new LiveScreenError("screen_changed");
  if (error.code === "invalid_action" || error.code === "tab_limit") throw new LiveScreenError("unsupported");
  throw new LiveScreenError("unavailable");
}

const UNREADABLE_TITLE = "A page that cannot be read (it did not load, or it is a browser page). Open an address to continue.";
const HANDED_TITLE = "A page the Browser handed to the owner: it needs a sign-in or a human check, or it runs something the Browser will not automate. You cannot read, click or type on it. `open` and the tab commands still work, and an address opens in a new tab, so do what the owner asks. If they asked for nothing else, tell them once: they can finish this page in the Browser and press Resume agent, or ask for another address.";
const TAKEN_TITLE = "The owner has taken the Browser. You cannot read or use it until they press Resume agent in the Browser. Tell them once and wait.";
/** How often a waiting action checks whether the Browser has gone to the owner. */
const OWNER_POLL_MS = 100;
/** The Browser is the owner's for now; an action that would wait for them is given up instead. */
class OwnerHasBrowser extends Error {}
/** Tab numbers remembered per session; pruned to the tabs that still exist past this size. */
const TAB_NUMBERS_MAX = 64;

/**
 * The Matrix Browser as a Live Control screen. It holds one broker run of kind
 * `live_control`, so the browser's single-writer rule, Pause, Take over and
 * Stop all apply to it, and it cannot drive Chrome while a Chat agent does.
 *
 * A page that fails to load leaves the Browser waiting for Stop. Here that is
 * an everyday event, so the screen stops its own run and claims the Browser
 * again, which is what the owner would otherwise do by hand.
 *
 * The Browser hands some pages to the owner: a sign-in, a human check, a page
 * with a part it will not automate. Its own agents wait for the owner there. A
 * live session reports the page instead and stays usable: another address
 * opens in a new tab under a new run, so the page is never attached again.
 */
export function createBrowserScreen(options: { broker: SharedBrowserBroker; ownerId: string; sessionId: string }): LiveScreen {
  const { broker } = options;
  const lifetime = new AbortController();
  let claims = 0;
  let binding!: SharedBrowserBinding;
  let grant!: ReturnType<SharedBrowserBroker["openRun"]>;
  function claim() {
    // The first run carries the session id, so the Browser shows which session holds it.
    const runId = claims === 0 ? options.sessionId : `${options.sessionId}r${claims}`;
    claims++;
    binding = { ownerId: options.ownerId, chatId: options.sessionId, runId, harness: "live_control" };
    grant = broker.openRun(binding, lifetime.signal);
  }
  try { claim(); } catch (error: unknown) { translate(error); }
  /** The broker accepts one action per observation, so only the newest reading can be acted on. */
  let latest: { id: string; refs: string[]; unreadable?: true; owner?: "handed" | "taken" } | undefined;
  /** Tab ids by the number the model was shown. Numbers are never reused within a session. */
  const tabNumbers = new Map<string, number>();
  let nextTabNumber = 1;
  let listedTabs: string[] = [];
  let currentTab: string | undefined;

  const stuck = () => { const state = broker.status(); return state.phase === "unavailable" && state.run?.runId === binding.runId; };
  async function recover(): Promise<boolean> {
    if (lifetime.signal.aborted) return false;
    try { await grant.close(); claim(); return true; }
    catch (error: unknown) { if (!(error instanceof SharedBrowserError)) throw error; return false; }
  }
  /** The owner holds the Browser under this run, by the Browser's doing or their own. */
  const held = () => { const state = broker.status(); return state.run?.runId === binding.runId && ["paused", "human"].includes(state.phase); };
  async function run(action: SharedBrowserBrokerAction, signal: AbortSignal) {
    if (held()) throw new OwnerHasBrowser();
    // The broker keeps an action open until the owner gives the Browser back. A person talking to it cannot wait that long.
    const waiting = new AbortController();
    const watch = setInterval(() => { if (held()) waiting.abort(); }, OWNER_POLL_MS);
    try { return await broker.execute(binding, action, AbortSignal.any([signal, lifetime.signal, waiting.signal])); }
    catch (error: unknown) {
      if (waiting.signal.aborted && !signal.aborted && !lifetime.signal.aborted) throw new OwnerHasBrowser();
      throw error;
    } finally { clearInterval(watch); }
  }
  /** The Browser ended this run by itself: it will not automate the page a second time. */
  const endedByBrowser = (result: Awaited<ReturnType<typeof run>>) => !result.success && result.automation?.run === null;
  function ownerReading(how: "handed" | "taken") {
    const id = `owner-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    latest = { id, refs: [], unreadable: true, owner: how };
    return { id, title: how === "handed" ? HANDED_TITLE : TAKEN_TITLE, elements: [], unreadable: true as const, owner: true as const };
  }
  /** `handoff` is set only while the Browser itself gave the page away. */
  const heldReading = () => ownerReading(broker.status().handoff ? "handed" : "taken");

  async function readTabs(signal: AbortSignal): Promise<Array<{ targetId: string; url: string }> | undefined> {
    try { return (await run({ action: "tabs" }, signal)).tabs?.slice(0, LIVE_CONTROL_LIMITS.tabsMax).map((tab) => ({ targetId: tab.targetId, url: tab.url })); }
    catch (error: unknown) {
      if (!(error instanceof SharedBrowserError)) throw error;
      // The list is a help, not a requirement: the reading stands without it.
      if (stuck()) await recover();
      return undefined;
    }
  }
  function numberTabs(tabs: Array<{ targetId: string; url: string }>) {
    for (const tab of tabs) if (!tabNumbers.has(tab.targetId)) tabNumbers.set(tab.targetId, nextTabNumber++);
    if (tabNumbers.size > TAB_NUMBERS_MAX) for (const id of [...tabNumbers.keys()]) if (!tabs.some((tab) => tab.targetId === id)) tabNumbers.delete(id);
    listedTabs = tabs.map((tab) => tab.targetId);
  }
  const tabByNumber = (wanted: number) => listedTabs.find((id) => tabNumbers.get(id) === wanted);

  function actionsFor(command: ScreenCommand, observationId: string, ref: string | undefined): SharedBrowserBrokerAction[] {
    switch (command.kind) {
      case "click":
        if (!ref) throw new LiveScreenError("screen_changed");
        return [{ action: "click", observationId, ref }];
      case "type":
        return [ref ? { action: "type", observationId, ref, text: command.text } : { action: "insert_text", observationId, text: command.text }];
      case "select":
        if (!ref) throw new LiveScreenError("screen_changed");
        return [{ action: "select", observationId, ref, value: command.option }];
      case "scroll":
        return [{ action: "scroll", observationId, direction: command.direction, steps: command.steps }];
      case "open":
        return [{ action: "navigate", url: command.target }];
      case "tab_new":
        return [{ action: "tab_new", ...(command.target ? { url: command.target } : {}) }];
      case "tab_switch": {
        const targetId = tabByNumber(command.tab);
        if (!targetId) throw new LiveScreenError("no_tab");
        return [{ action: "tab_switch", targetId }];
      }
      case "tab_close": {
        if (command.tab === "all") {
          // The tab in view goes first, so the Browser is not left showing a tab that is about to close.
          const ids = [...listedTabs].sort((a, b) => Number(b === currentTab) - Number(a === currentTab));
          if (!ids.length) throw new LiveScreenError("no_tab");
          return ids.map((targetId) => ({ action: "tab_close", targetId }));
        }
        const targetId = command.tab === "current" ? currentTab : tabByNumber(command.tab);
        if (!targetId) throw new LiveScreenError("no_tab");
        return [{ action: "tab_close", targetId }];
      }
      case "press": {
        const key = command.keys[command.keys.length - 1]!;
        const modifiers = command.keys.slice(0, -1);
        if (!(NAMED_KEYS.has(key) || /^[a-z0-9]$/.test(key)) || modifiers.some((modifier) => !MODIFIERS.has(modifier))) throw new LiveScreenError("unsupported");
        return [{ action: "press", observationId, key, ...(modifiers.length ? { modifiers: modifiers as Modifier[] } : {}) } as SharedBrowserBrokerAction];
      }
    }
  }
  const opensAddress = (command: ScreenCommand) => command.kind === "open" || command.kind === "tab_new";
  const needsNoPage = (command: ScreenCommand) => opensAddress(command) || command.kind === "tab_switch" || command.kind === "tab_close";

  /** One reading of the page, or a note that it cannot be read. */
  async function snapshot(signal: AbortSignal) {
    try { return await run({ action: "snapshot" }, signal); }
    catch (error: unknown) {
      if (!(error instanceof SharedBrowserError)) throw error;
      // Chrome's own pages and its error pages have no address the Browser may read.
      if (error.code === "invalid_action") return "unreadable" as const;
      if (!stuck() || !await recover()) translate(error);
      try { return await run({ action: "snapshot" }, signal); }
      catch (again: unknown) {
        if (again instanceof SharedBrowserError && again.code === "invalid_action") return "unreadable" as const;
        translate(again);
      }
    }
  }

  return {
    async observe(signal, observeOptions) {
      latest = undefined;
      if (stuck()) await recover();
      let tabs: Awaited<ReturnType<typeof readTabs>>;
      let result: Awaited<ReturnType<typeof snapshot>>;
      try {
        // Listed before the page is read: any other action would make the reading stale.
        tabs = observeOptions?.frame ? await readTabs(signal) : undefined;
        result = await snapshot(signal);
      } catch (error: unknown) {
        if (error instanceof OwnerHasBrowser) return heldReading();
        throw error;
      }
      if (result === "unreadable") {
        const id = `unreadable-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
        latest = { id, refs: [], unreadable: true };
        if (tabs) numberTabs(tabs);
        return { id, title: UNREADABLE_TITLE, elements: [], unreadable: true,
          ...(tabs ? { tabs: tabs.map((tab) => ({ number: tabNumbers.get(tab.targetId)!, url: tab.url, current: tab.targetId === currentTab })) } : {}) };
      }
      if (endedByBrowser(result)) { await recover(); return ownerReading("handed"); }
      if (!result.success || !result.observationId) throw new LiveScreenError("unavailable");
      const elements = result.elements ?? [];
      latest = { id: result.observationId, refs: elements.map((element) => element.ref) };
      if (result.targetId) currentTab = result.targetId;
      if (tabs) numberTabs(tabs);
      let frame: string | undefined;
      if (observeOptions?.frame) {
        // A picture is a help, not a requirement: the reading stands without it.
        try { frame = (await run({ action: "capture", observationId: result.observationId }, signal)).frame; }
        catch (error: unknown) { if (!(error instanceof SharedBrowserError || error instanceof OwnerHasBrowser)) throw error; }
      }
      return {
        id: result.observationId,
        ...(result.title ? { title: result.title } : {}),
        ...(result.url ? { url: result.url } : {}),
        ...(result.content ? { text: result.content } : {}),
        ...(frame ? { frame } : {}),
        // The list is taken first, so the tab in view may still have been loading. Its reading is the newer word.
        ...(tabs ? { tabs: tabs.map((tab) => ({ number: tabNumbers.get(tab.targetId)!, url: tab.targetId === currentTab && result.url ? result.url : tab.url, current: tab.targetId === currentTab })) } : {}),
        elements: elements.map((element, index) => ({
          index, name: element.name,
          // The snapshot calls a native checkbox or radio a textbox; its state says what it is.
          role: element.role === "textbox" && element.state && /checked/.test(element.state) ? "checkbox" : element.role,
          ...(element.state ? { state: element.state } : {}),
        })),
      };
    },
    async execute(command, target, signal) {
      const reading = latest;
      if (!reading || reading.id !== target.readingId) throw new LiveScreenError("screen_changed");
      if (reading.owner) {
        // Only the owner gives back a Browser they took. One the Browser gave away may be left, never used.
        if (reading.owner === "taken" || !needsNoPage(command)) throw new LiveScreenError("owner_page");
        if (!await recover()) throw new LiveScreenError("unavailable");
      } else if (reading.unreadable && !needsNoPage(command)) throw new LiveScreenError("unsupported");
      // Going to an address in the tab the Browser gave away would attach that page again.
      const actions: SharedBrowserBrokerAction[] = reading.owner && command.kind === "open" ? [{ action: "tab_new", url: command.target }]
        : actionsFor(command, reading.id, target.element ? reading.refs[target.element.index] : undefined);
      latest = undefined;
      for (const action of actions) {
        let result: Awaited<ReturnType<typeof run>>;
        try { result = await run(action, signal); }
        catch (error: unknown) {
          if (error instanceof OwnerHasBrowser) throw new LiveScreenError("owner_page");
          if (!(error instanceof SharedBrowserError)) throw error;
          const wasStuck = stuck();
          if (wasStuck) await recover();
          if (opensAddress(command) && error.code === "invalid_action") throw new LiveScreenError("bad_address");
          // The Browser reports a page that will not load the same way as losing Chrome; the next reading tells them apart.
          if (opensAddress(command) && error.code === "browser_unavailable" && wasStuck) throw new LiveScreenError("load_failed");
          translate(error);
        }
        if (endedByBrowser(result)) { await recover(); throw new LiveScreenError("owner_page"); }
        if (!result.success) throw new LiveScreenError(held() ? "owner_page" : "screen_changed");
        if (action.action === "tab_close") { listedTabs = listedTabs.filter((id) => id !== action.targetId); if (currentTab === action.targetId) currentTab = undefined; }
        if (action.action === "tab_switch") currentTab = action.targetId;
      }
    },
    phase() {
      const state = broker.status();
      return state.run?.runId === binding.runId && ["pausing", "paused", "human", "resuming"].includes(state.phase) ? "paused" : "ready";
    },
    async close() {
      lifetime.abort();
      await grant.close();
    },
  };
}
