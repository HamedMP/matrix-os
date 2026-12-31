import { randomUUID } from "node:crypto";
import {
  LIVE_CONTROL_LIMITS, type LiveControlClientFrame, type LiveControlCommand, type LiveControlElement, type LiveControlEndReason,
  type LiveControlErrorCode, type LiveControlPhase, type LiveControlReviewAction, type LiveControlServerFrame,
} from "@matrix-os/contracts/live-control";
import { parseCommandLine } from "./command-lines.js";
import { resolveElement } from "./element-match.js";
import { matchInstantCommand } from "./instant-commands.js";
import type { LiveModelConnect, LiveModelSession, LiveModelToolCall } from "./live-model.js";
import { buildLiveControlPrompt, describeScreen, LIVE_CONTROL_TOOLS } from "./prompt.js";
import { assessCommand, reviewActionFor } from "./safety-rules.js";
import { LiveScreenError, type LiveScreen, type LiveSurface, type ScreenCommand, type ScreenReading } from "./screen.js";

export interface LiveControlSessionOptions {
  sessionId: string;
  screen: LiveScreen;
  connectModel: LiveModelConnect;
  send(frame: LiveControlServerFrame): void;
  /** Names of the Matrix apps the owner can open. */
  apps(): Promise<readonly string[]>;
  /** App names the owner's client says it can open, such as its built-in apps. Untrusted labels, already bounded. */
  clientApps?: readonly string[];
  /** Pause before each command, from the owner's action speed setting. */
  paceMs(): number;
  instructions?: string;
  voiceReplies?: boolean;
  reviewTimeoutMs?: number;
  shellActionTimeoutMs?: number;
  onEnded?(reason: LiveControlEndReason): void;
}

type ReviewOutcome = "allowed" | "denied" | "timeout" | "cancelled";
interface Outcome { text: string; halt?: boolean }

const OK: Outcome = { text: "ok" };
const SCREEN_CHANGED: Outcome = { text: "the screen changed; use the new list", halt: true };
const STOPPED: Outcome = { text: "stopped", halt: true };
const shortId = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const ADDRESS = /^(?:https?:\/\/\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]\S*)?)$/i;
const isScreenCommand = (command: LiveControlCommand): command is ScreenCommand =>
  ["click", "type", "select", "press", "scroll", "open", "tab_new", "tab_switch", "tab_close"].includes(command.kind);
const isTabCommand = (command: LiveControlCommand) => command.kind === "tab_new" || command.kind === "tab_switch" || command.kind === "tab_close";
const fullAddress = (text: string) => (/^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`);
const isBrowserApp = (name: string) => /^(?:the\s+)?(?:matrix\s+)?browser$/i.test(name.trim());
/** What the model is told when a screen command fails for a reason it can act on. None of these ends the call. */
const SCREEN_FAILURES: Partial<Record<LiveScreenError["code"], string>> = {
  unsupported: "not supported on this screen",
  load_failed: "that page did not load",
  bad_address: "that address cannot be opened",
  no_tab: "no such tab; use the Tabs list",
  owner_page: "the owner has this page; nothing was done. They finish it in the Browser and press Resume agent, or ask for another address",
};

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * One owner's live session (spec 2798). The model decides what to try; this
 * decides what actually runs. Every command is parsed by the grammar, pointed at
 * a control found again on a fresh reading, passed through the safety rules and,
 * where they say so, held for the owner. Nothing the model or a page writes can
 * approve a review, and nothing queued survives Stop or an interruption.
 */
export function createLiveControlSession(options: LiveControlSessionOptions) {
  const reviewTimeoutMs = options.reviewTimeoutMs ?? LIVE_CONTROL_LIMITS.reviewTimeoutMs;
  const shellActionTimeoutMs = options.shellActionTimeoutMs ?? LIVE_CONTROL_LIMITS.shellActionTimeoutMs;
  let phase: LiveControlPhase = "connecting";
  let revision = 0;
  let ended = false;
  let model: LiveModelSession | undefined;
  /** The element list the model was last shown; `#N` refers to this. */
  let lastGiven: LiveControlElement[] = [];
  let run: AbortController | undefined;
  /** Why the current run was cut short: the owner pressed Stop, or spoke over it. */
  let cutBy: "stop" | "interrupted" | undefined;
  let tail: Promise<void> = Promise.resolve();
  let active = 0;
  let pendingReview: { id: string; finish(outcome: ReviewOutcome): void } | undefined;
  let pendingShell: { id: string; finish(ok: boolean | undefined): void } | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  /** Start times of recent commands; never longer than the per-minute cap. */
  const recentCommands: number[] = [];
  /** Reads and commands in a row that found no screen. The owner is told once, not every time. */
  let unreachable = 0;
  /** The owner has been told the Browser gave them the page in view. Told once per page, not on every reading. */
  let ownerTold = false;

  const log = (message: string, error: unknown) => console.warn(`[live-control] ${message}`, error instanceof Error ? error.name : "UnknownError");
  function send(frame: LiveControlServerFrame) {
    try { options.send(frame); } catch (error: unknown) { log("client send failed", error); }
  }
  function setPhase(next: LiveControlPhase) {
    if (phase === next || (ended && next !== "ended")) return;
    phase = next;
    send({ type: "state", phase, revision: ++revision });
  }
  const fail = (code: LiveControlErrorCode) => send({ type: "error", code });
  function touch() {
    if (ended) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { void end("idle"); }, LIVE_CONTROL_LIMITS.idleTimeoutMs);
    idleTimer.unref?.();
  }
  function noteOwner(reading: ScreenReading) {
    if (reading.owner && !ownerTold) fail("owner_page");
    ownerTold = Boolean(reading.owner);
  }
  function screenUnavailable(): Outcome {
    if (unreachable++ === 0) { fail("unavailable"); return { text: "the screen is unavailable", halt: true }; }
    return { text: "the screen is still unavailable; stop and tell the owner", halt: true };
  }
  /** The apps the owner can open: the client's own first, then the ones installed on the computer. */
  async function appNames(): Promise<string[]> {
    const installed = await options.apps().catch((error: unknown) => { log("app list unavailable", error); return []; });
    const seen = new Set<string>();
    return [...(options.clientApps ?? []), ...installed]
      .filter((name) => { const key = name.trim().toLowerCase(); if (!key || seen.has(key)) return false; seen.add(key); return true; })
      .slice(0, LIVE_CONTROL_LIMITS.appsMax);
  }
  function enqueue(work: () => Promise<void>) {
    active++;
    tail = tail.then(work).catch((error: unknown) => { log("session work failed", error); fail("internal"); }).finally(() => { active--; });
  }

  async function read(signal: AbortSignal): Promise<ScreenReading | Outcome> {
    if (options.screen.phase() === "paused") setPhase("paused");
    try {
      const reading = await options.screen.observe(signal);
      unreachable = 0;
      noteOwner(reading);
      return reading;
    } catch (error: unknown) {
      if (signal.aborted) return STOPPED;
      if (error instanceof LiveScreenError && error.code === "busy") { fail("busy"); return { text: "the browser is busy", halt: true }; }
      if (!(error instanceof LiveScreenError)) log("screen read failed", error);
      return screenUnavailable();
    } finally {
      if (phase === "paused") setPhase("acting");
    }
  }
  const isOutcome = (value: ScreenReading | Outcome): value is Outcome => "text" in value && !("elements" in value);

  function review(action: LiveControlReviewAction, element: LiveControlElement | undefined, signal: AbortSignal): Promise<ReviewOutcome> {
    const id = shortId("rv");
    setPhase("reviewing");
    send({ type: "review.request", reviewId: id, action, ...(element ? { element } : {}), expiresInMs: reviewTimeoutMs });
    return new Promise<ReviewOutcome>((resolve) => {
      const onAbort = () => finish("cancelled");
      const timer = setTimeout(() => finish("timeout"), reviewTimeoutMs);
      const finish = (outcome: ReviewOutcome) => {
        if (pendingReview?.id !== id) return;
        pendingReview = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        send({ type: "review.closed", reviewId: id, outcome });
        setPhase("acting");
        resolve(outcome);
      };
      pendingReview = { id, finish };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  }

  function shellAction(kind: "open" | "focus", target: string, signal: AbortSignal, surface: LiveSurface | null = isBrowserApp(target) ? "page" : "desktop"): Promise<Outcome> {
    const id = shortId("sa");
    send({ type: "shell.action", actionId: id, kind, target });
    return new Promise<Outcome>((resolve) => {
      const onAbort = () => finish(undefined);
      const timer = setTimeout(() => finish(undefined), shellActionTimeoutMs);
      const finish = (ok: boolean | undefined) => {
        if (pendingShell?.id !== id) return;
        pendingShell = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        // An app or window is part of the desktop; the Browser's page is the other thing a session can look at.
        if (ok === true && surface) options.screen.show?.(surface);
        resolve(ok === true ? OK : signal.aborted ? STOPPED : { text: ok === false ? "that could not be opened" : "the app did not respond" });
      };
      pendingShell = { id, finish };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  }

  function allowedByRate(): boolean {
    const now = Date.now();
    while (recentCommands.length && now - recentCommands[0]! >= 60_000) recentCommands.shift();
    if (recentCommands.length >= LIVE_CONTROL_LIMITS.commandsPerMinuteMax) return false;
    recentCommands.push(now);
    return true;
  }

  /** Finds the command's element on `reading`, or says why it cannot. */
  function locate(command: ScreenCommand, reading: ScreenReading): { element?: LiveControlElement } | Outcome {
    if (!("element" in command) || command.element === undefined) return {};
    const found = resolveElement(lastGiven, command.element, reading.elements);
    if (found.ok) return { element: found.element };
    return found.reason === "unknown_element" ? { text: "no such element; use the list", halt: true } : SCREEN_CHANGED;
  }

  async function runOnScreen(command: ScreenCommand, signal: AbortSignal): Promise<Outcome> {
    if (!allowedByRate()) { fail("rate_limited"); return { text: "too many commands; slow down", halt: true }; }
    let reading = await read(signal);
    if (isOutcome(reading)) return reading;
    let located = locate(command, reading);
    if ("text" in located) return located;
    // Where the screen says which buttons sit by the cursor, Enter is judged by those; otherwise by every button on it.
    const submitLabel = (reading.near ?? reading.elements.filter((element) => /button|link/.test(element.role)).map((element) => element.name)).find((name) => reviewActionFor(name));
    const decision = assessCommand(command, { element: located.element, submitLabel });
    if (decision.decision === "refuse") {
      fail("refused");
      return { text: decision.reason === "secret_field" ? "refused: that is a secret field; ask the owner to type it" : "no such element; use the list", halt: true };
    }
    if (decision.decision === "review") {
      const outcome = await review(decision.action, located.element, signal);
      if (outcome !== "allowed") {
        if (outcome === "timeout") fail("review_timeout");
        return { text: outcome === "denied" ? "the owner said no" : outcome === "timeout" ? "the owner did not answer" : "stopped", halt: true };
      }
      // The screen may have changed while the owner decided.
      reading = await read(signal);
      if (isOutcome(reading)) return reading;
      located = locate(command, reading);
      if ("text" in located) return located;
    }
    if (signal.aborted) return STOPPED;
    send({ type: "command", command, ...(located.element ? { element: located.element } : {}) });
    await sleep(options.paceMs(), signal);
    if (signal.aborted) return STOPPED;
    if (options.screen.phase() === "paused") setPhase("paused");
    try {
      await options.screen.execute(command, { readingId: reading.id, ...(located.element ? { element: located.element } : {}) }, signal);
    } catch (error: unknown) {
      if (error instanceof LiveScreenError) {
        if (error.code === "screen_changed") return SCREEN_CHANGED;
        const told = SCREEN_FAILURES[error.code];
        if (told) return { text: told };
        if (error.code === "busy") { fail("busy"); return { text: "the browser is busy", halt: true }; }
        return screenUnavailable();
      }
      if (signal.aborted) return STOPPED;
      log("command failed", error);
      fail("internal");
      // The command may or may not have taken effect. It is never replayed.
      return { text: "that may not have worked; check the new screen", halt: true };
    } finally {
      if (phase === "paused") setPhase("acting");
    }
    touch();
    return OK;
  }

  /** Looks at the other part of a two-part screen. Going back to the page brings the Browser forward for the owner. */
  async function showSurface(surface: LiveSurface, signal: AbortSignal) {
    if (options.screen.show?.(surface) && surface === "page") await shellAction("focus", "Browser", signal, null);
  }

  function overlay(command: Extract<LiveControlCommand, { kind: "point" | "circle" | "clear" }>): Outcome {
    if (command.kind === "clear") { send({ type: "command", command }); return OK; }
    const element = lastGiven.find((candidate) => candidate.index === command.element);
    if (!element) return { text: "no such element; use the list" };
    send({ type: "command", command, element });
    return OK;
  }

  async function runCommand(command: LiveControlCommand, signal: AbortSignal): Promise<Outcome> {
    switch (command.kind) {
      case "say": send({ type: "say", text: command.text }); return OK;
      case "done": send({ type: "say", text: command.summary }); return OK;
      case "look": return OK;
      case "wait": await sleep(command.ms, signal); return signal.aborted ? STOPPED : OK;
      case "point": case "circle": case "clear": return overlay(command);
      case "focus": return shellAction("focus", command.target, signal);
      case "show":
        if (!options.screen.show) return { text: "there is only this screen" };
        await showSurface(command.surface, signal);
        return signal.aborted ? STOPPED : OK;
      case "open":
        if (!ADDRESS.test(command.target.trim())) return shellAction("open", command.target, signal);
        await showSurface("page", signal);
        return runOnScreen({ kind: "open", target: fullAddress(command.target) }, signal);
      default:
        if (!isScreenCommand(command)) return { text: "not a command" };
        // Tabs belong to the Browser, whatever the session was looking at.
        if (isTabCommand(command)) await showSurface("page", signal);
        return runOnScreen(command.kind === "tab_new" && command.target ? { kind: "tab_new", target: fullAddress(command.target) } : command, signal);
    }
  }

  const linesOf = (args: Record<string, unknown>) => (Array.isArray(args.lines) ? args.lines : [])
    .filter((line): line is string => typeof line === "string")
    .slice(0, LIVE_CONTROL_LIMITS.linesPerCallMax)
    .map((line) => line.slice(0, LIVE_CONTROL_LIMITS.lineMax + 1));

  async function freshScreen(): Promise<string | undefined> {
    try {
      const reading = await options.screen.observe(AbortSignal.timeout(10_000), { frame: true });
      lastGiven = reading.elements;
      noteOwner(reading);
      // The picture goes first so the model has it when the description arrives.
      if (reading.frame && !ended) model?.sendFrame?.(reading.frame);
      return describeScreen(reading);
    } catch (error: unknown) {
      if (!(error instanceof LiveScreenError)) log("screen read failed", error);
      return undefined;
    }
  }

  async function runLines(commands: Array<{ line: string; command: LiveControlCommand | null }>): Promise<{ results: string[]; cut?: "stop" | "interrupted" }> {
    const controller = new AbortController();
    run = controller;
    cutBy = undefined;
    setPhase("acting");
    const results: string[] = [];
    let invalid = 0;
    try {
      for (const { line, command } of commands) {
        if (controller.signal.aborted) break;
        if (!command) {
          results.push(`${line} -> not a command`);
          if (++invalid >= LIVE_CONTROL_LIMITS.invalidLinesPerCallMax) break;
          continue;
        }
        const outcome = await runCommand(command, controller.signal);
        results.push(`${line} -> ${outcome.text}`);
        if (outcome.halt) break;
      }
      return { results, ...(controller.signal.aborted ? { cut: cutBy ?? "stop" } : {}) };
    } finally {
      if (run === controller) run = undefined;
    }
  }

  async function handleTool(call: LiveModelToolCall) {
    if (ended || !model) return;
    touch();
    const reply = (result: Record<string, unknown>) => { if (!ended) model?.sendToolResult(call.id, call.name, result); };
    if (call.name === "say") {
      const text = typeof call.args.text === "string" ? call.args.text.trim().slice(0, LIVE_CONTROL_LIMITS.replyMax) : "";
      if (text) send({ type: "say", text });
      reply({ ok: true });
    } else if (call.name === "look") {
      const screen = await freshScreen();
      reply(screen ? { screen } : { error: "the screen is unavailable" });
    } else if (call.name === "draw") {
      const results = linesOf(call.args).map((line) => {
        const command = parseCommandLine(line);
        return `${line} -> ${command && (command.kind === "point" || command.kind === "circle" || command.kind === "clear") ? overlay(command).text : "not a drawing"}`;
      });
      reply({ results });
    } else if (call.name === "act") {
      const { results, cut } = await runLines(linesOf(call.args).map((line) => ({ line, command: parseCommandLine(line) })));
      const screen = await freshScreen();
      setPhase("idle");
      // Stop means wait. Speaking over it means listen: the owner may be adding to the request, not cancelling it.
      const note = cut === "stop" ? { stopped: true, note: "The owner stopped this. Wait for their next request." }
        : cut === "interrupted" ? { interrupted: true, note: "The owner spoke while this ran. Lines not listed in results did not run. Do what the owner wants now, including any of those lines that are still wanted." }
        : {};
      reply({ results, ...(screen ? { screen } : {}), ...note });
    } else {
      reply({ error: "unknown tool" });
    }
  }

  async function ownerText(text: string) {
    if (ended || !model) return;
    const instant = matchInstantCommand(text, { apps: await appNames() });
    if (instant) {
      await runLines(instant.map((command) => ({ line: command.kind, command })));
      setPhase("idle");
      return;
    }
    const screen = await freshScreen();
    if (!ended) model.sendText(screen ? `${screen}\n\nOwner: ${text}` : `Owner: ${text}`);
  }

  function stop() {
    cutBy = "stop";
    run?.abort();
    pendingReview?.finish("cancelled");
    pendingShell?.finish(undefined);
  }

  async function end(reason: LiveControlEndReason) {
    if (ended) return;
    ended = true;
    clearTimeout(idleTimer);
    clearTimeout(maxTimer);
    stop();
    try { model?.close(); } catch (error: unknown) { log("model close failed", error); }
    try { await options.screen.close(); } catch (error: unknown) { log("screen close failed", error); }
    phase = "ended";
    send({ type: "ended", reason });
    options.onEnded?.(reason);
  }

  return {
    async start() {
      send({ type: "state", phase, revision });
      try {
        model = await options.connectModel({
          system: buildLiveControlPrompt(options.instructions, { apps: await appNames(), desktop: Boolean(options.screen.show) }),
          tools: LIVE_CONTROL_TOOLS,
          events: {
            toolCall: (call) => { if (!ended) enqueue(() => handleTool(call)); },
            caption: (role, text) => { const trimmed = text.trim().slice(0, LIVE_CONTROL_LIMITS.replyMax); if (trimmed && !ended) send({ type: "caption", role, text: trimmed }); },
            audio: (data) => { if (options.voiceReplies && !ended && data.length <= LIVE_CONTROL_LIMITS.audioChunkBase64Max) send({ type: "audio", data }); },
            interrupted: () => { if (run && !run.signal.aborted) { cutBy = "interrupted"; run.abort(); } },
            closed: () => { void end("unavailable"); },
          },
        });
      } catch (error: unknown) {
        log("model connection failed", error);
        await end("unavailable");
        return;
      }
      if (ended) { model.close(); return; }
      send({ type: "ready", sessionId: options.sessionId });
      setPhase("idle");
      touch();
      maxTimer = setTimeout(() => { void end("expired"); }, LIVE_CONTROL_LIMITS.sessionMaxMs);
      maxTimer.unref?.();
    },
    receive(frame: LiveControlClientFrame) {
      if (ended) return;
      switch (frame.type) {
        case "ping": send({ type: "pong" }); return;
        case "audio": touch(); model?.sendAudio(frame.data); return;
        case "text":
          touch();
          // While it is acting, typed words are a correction for the model, not a new instant command.
          if (active > 0) model?.sendText(`Owner: ${frame.text}`);
          else enqueue(() => ownerText(frame.text));
          return;
        case "stop": stop(); return;
        case "end": void end("stopped"); return;
        case "review.answer": if (pendingReview?.id === frame.reviewId) pendingReview.finish(frame.allow ? "allowed" : "denied"); return;
        case "shell.result": if (pendingShell?.id === frame.actionId) pendingShell.finish(frame.ok); return;
        case "screen.reading": case "screen.result": case "screen.failed": options.screen.receive?.(frame); return;
        case "start": return;
      }
    },
    end,
    busy: () => active > 0,
    phase: () => phase,
  };
}
export type LiveControlSession = ReturnType<typeof createLiveControlSession>;
