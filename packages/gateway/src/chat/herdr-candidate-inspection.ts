import { z } from "zod/v4";
import { desktopLinkWorkspaceId } from "@matrix-os/contracts/desktop-link";
import { HERDR_TERMINAL_WORKSPACE_ID, HerdrCandidateInputSchema, type HerdrSession } from "@matrix-os/contracts/herdr-terminals";
import type { DesktopLinkRegistry } from "../desktop-link/registry.js";
import type { HerdrAdapter } from "../herdr/adapter.js";
import type { TerminalInputActivity } from "../terminal-agent/input-activity.js";
import type { HerdrChatInspection } from "./herdr-chat-target.js";
import type { ManagedTerminalBroker } from "./managed-terminal-source.js";

type CandidateAdapter = Pick<HerdrAdapter, "bindChatTerminal"> & Partial<Pick<HerdrAdapter, "listForChatControl">>;

export const HerdrCandidateActionSchema = HerdrCandidateInputSchema.extend({
  action: z.enum(["inspect", "recommend"]),
});

type CandidateAction = z.infer<typeof HerdrCandidateActionSchema>;
const MAX_INSPECTIONS = 5;
const MAX_RECOMMENDATIONS = 3;
const CONTEXT_LINES = 8;
const MAX_CONTEXT_CHARS = 1600;

function excerptFromRead({ history, screen }: { history: string; screen: string }) {
  const text = history ? history + "\n" + screen : screen;
  return text.trimEnd().split("\n").slice(-CONTEXT_LINES).join("\n").slice(-MAX_CONTEXT_CHARS);
}

/** A confirmed inventory row makes a proposal possible; it confers no attach authority. */
async function resolveCandidate(
  address: string, options: {
    adapter: CandidateAdapter | null;
    desktops?: DesktopLinkRegistry | null;
    managed?: ManagedTerminalBroker | null;
  }, signal: AbortSignal,
) {
  const separator = address.lastIndexOf("/");
  const route = address.slice(0, separator);
  const sessionId = address.slice(separator + 1);
  const native = /^desktop:([0-9a-f]{64})(?:\/machine:(.+))?$/.exec(route);
  let rows: HerdrSession[];
  let workspaceId = HERDR_TERMINAL_WORKSPACE_ID;
  let machine: string | undefined;
  if (native) {
    const deviceId = native[1]!;
    const lease = await options.desktops?.chatLease(deviceId);
    const desktop = lease && options.desktops?.adapter(deviceId);
    if (!lease || !desktop || signal.aborted) return null;
    const inventory = await desktop.listForLinkedChatControl();
    if (!inventory.available || !await lease.validate()) return null;
    rows = inventory.sessions;
    machine = native[2];
    workspaceId = desktopLinkWorkspaceId(deviceId);
  } else if (route.startsWith("matrix:")) {
    const inventory = await options.managed?.terminals(route.slice("matrix:".length), signal);
    if (!inventory?.available) return null;
    rows = inventory.sessions;
  } else {
    const inventory = await options.adapter?.listForChatControl?.();
    if (!inventory?.available) return null;
    rows = inventory.sessions;
    machine = route.startsWith("machine:") ? route.slice("machine:".length) : undefined;
  }
  signal.throwIfAborted();
  const matches = rows.filter(row => row.id === sessionId && row.machine === machine);
  const row = matches.length === 1 ? matches[0] : undefined;
  if (!row?.revision) return null;
  return {
    candidate: { address, title: row.title, revision: row.revision, status: row.status,
      ...(row.statusMessage ? { context: row.statusMessage } : {}) },
    ref: { workspaceId, tabId: row.tabId },
    /** Preselection only observes already worktree-qualified local/direct sources. */
    canBindForRead: !native && !route.startsWith("matrix:"),
  };
}

export function createHerdrCandidateInspection(options: Parameters<typeof resolveCandidate>[1] & {
  inputActivity: TerminalInputActivity;
}) {
  type Candidate = NonNullable<Awaited<ReturnType<typeof resolveCandidate>>>["candidate"];
  const runs = new WeakMap<AbortSignal, { inspected: Map<string, Candidate>; inspections: number; recommendations: number }>();
  return async function handle(
    input: CandidateAction, runSignal: AbortSignal, callerSignal: AbortSignal, inspection?: HerdrChatInspection,
  ) {
    const signal = AbortSignal.any([runSignal, callerSignal, AbortSignal.timeout(10_000)]);
    signal.throwIfAborted();
    let run = runs.get(runSignal);
    if (!run) {
      run = { inspected: new Map(), inspections: 0, recommendations: 0 };
      runs.set(runSignal, run);
    }
    if (input.action === "recommend") {
      const prior = run.inspected.get(input.address);
      if (!prior || run.recommendations >= MAX_RECOMMENDATIONS) return null;
      run.recommendations += 1;
      const current = await resolveCandidate(input.address, options, signal);
      if (!current || current.candidate.revision !== prior.revision || current.candidate.title !== prior.title) return null;
      return { recommendation: { address: prior.address, title: prior.title, revision: prior.revision } };
    }
    if (run.inspections >= MAX_INSPECTIONS) return null;
    run.inspections += 1;
    const match = await resolveCandidate(input.address, options, signal);
    if (!match) return null;
    const { candidate, ref } = match;
    let excerpt: string | undefined;
    if (match.canBindForRead && inspection && options.adapter) {
      const handle = await options.adapter.bindChatTerminal(ref, inspection.executionRoot, {
        worktreeId: inspection.worktreeId, revision: candidate.revision, signal, inputActivity: options.inputActivity,
      });
      if (handle) {
        try {
          excerpt = excerptFromRead(await handle.read(CONTEXT_LINES));
        } finally {
          handle.close();
        }
      }
    }
    signal.throwIfAborted();
    run.inspected.set(input.address, candidate);
    return { candidate, inspection: excerpt ? { state: "read" as const, excerpt } : { state: "unavailable" as const } };
  };
}
