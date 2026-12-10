// Outcome: a Studio edit that goes to a server (archive a project, remove a computer, sync tabs) shows at
// once and is then either confirmed or returned under a visible notice with Retry; it never just vanishes,
// two writers never overwrite each other, and once the network is quiet the screen shows the server's state.
// Faults detected: a rollback without a notice, a stale or repeated response or push replacing newer state,
// a push wiping pending edits, a late answer to an older attempt rolling back a retry, a request sent on the
// wrong revision (lost update), more than 32 unsaved edits, an edit refused at the cap without a notice.
//
// The reference model below mirrors specs/2781-studio-shell/models/OptimisticUi.tla action by action (same
// names). The real code under test is packages/ui/src/studio/model/optimistic.ts; the server, the network
// and the second writer are simulated here, as in the TLA+ model.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createOptimisticValue, dismissOptimistic, dismissOptimisticOverflow, failOptimistic, nextOptimisticRequest, observeOptimistic,
  OPTIMISTIC_MAX_PENDING, optimisticView, retryOptimistic, settleOptimistic, submitOptimistic,
  type OptimisticState,
} from "@matrix-os/ui/studio";

/** A document is the sorted set of edits it contains (the TLA+ abstraction); an edit adds itself. */
type Doc = readonly string[];
const add = (doc: Doc, edit: string): Doc => (doc.includes(edit) ? doc : [...doc, edit].sort());
const sorted = (items: Iterable<string>): string[] => [...items].sort();

interface Req { id: string; att: number; base: number; val: Doc }
interface Resp { id: string; att: number; ok: boolean; rev: number; val: Doc }

/** The TLA+ state: server, second writer, the client as the spec says it must be, network, ghosts. */
class Reference {
  log: Doc[] = [];
  applied = new Set<string>();
  rejected = new Set<string>();
  otherDone = 0;
  otherBase = 0;
  otherVal: Doc = [];
  base = 0;
  confirmed: Doc = [];
  pending: { id: string; att: number; sent: boolean }[] = [];
  notices: { id: string; att: number; why: "conflict" | "failed" }[] = [];
  reqs: Req[] = [];
  resps: Resp[] = [];
  pushed = 0;
  submitted = new Set<string>();
  acked = new Set<string>();
  dismissed = new Set<string>();
  refused = new Set<string>();
  edits = 0;
  // Counters the tests use to prove the runs were not vacuous.
  refusals = 0;
  timeouts = 0;
  retries = 0;
  lateAnswers = 0;

  get rev(): number { return this.log.length; }
  val(n: number): Doc { return n === 0 ? [] : this.log[n - 1]!; }
  get serverVal(): Doc { return this.val(this.rev); }
  get quiescent(): boolean { return this.pending.length === 0 && this.reqs.length === 0 && this.resps.length === 0 && this.pushed === this.rev; }
  observe(rev: number, val: Doc): void {
    if (rev > this.base) { this.base = rev; this.confirmed = val; }
  }
}

interface Real { state: OptimisticState<Doc, string>; lastRevision: number }

const fresh = (): { model: Reference; real: Real } => ({ model: new Reference(), real: { state: createOptimisticValue<Doc, string>([], 0), lastRevision: 0 } });

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as object)) deepFreeze(child);
  }
  return value;
}

// ---- Actions (OptimisticUi.tla names). Each applies the same stimulus to the reference and the real code. ----

function edit(m: Reference, r: Real): void {
  const id = `e${m.edits++}`;
  m.submitted.add(id);
  if (m.pending.length + m.notices.length < OPTIMISTIC_MAX_PENDING) m.pending.push({ id, att: 1, sent: false });
  else { m.refused.add(id); m.refusals += 1; }
  r.state = submitOptimistic(r.state, id, id);
}

function send(m: Reference, r: Real): void {
  const head = m.pending[0]!;
  const document = r.state.confirmed;
  const { state, request } = nextOptimisticRequest(r.state);
  r.state = state;
  expect(request).toEqual({ id: head.id, attempt: head.att, baseRevision: m.base, edit: head.id });
  head.sent = true;
  // The write carries the whole document the real client holds, on the revision the real client names.
  m.reqs.push({ id: request!.id, att: request!.attempt, base: request!.baseRevision, val: add(document, request!.edit) });
}

function serverReceive(m: Reference, index: number): void {
  const [q] = m.reqs.splice(index % m.reqs.length, 1);
  if (m.applied.has(q!.id)) {
    m.resps.push({ id: q!.id, att: q!.att, ok: true, rev: m.rev, val: m.serverVal });
  } else if (q!.base === m.rev) {
    m.log.push(q!.val);
    m.applied.add(q!.id);
    m.resps.push({ id: q!.id, att: q!.att, ok: true, rev: m.rev, val: q!.val });
  } else {
    m.rejected.add(`${q!.id}#${q!.att}`);
    m.resps.push({ id: q!.id, att: q!.att, ok: false, rev: m.rev, val: m.serverVal });
  }
}

function deliverResp(m: Reference, r: Real, index: number, keep: boolean): void {
  const at = index % m.resps.length;
  const resp = m.resps[at]!;
  if (!keep) m.resps.splice(at, 1);
  m.observe(resp.rev, resp.val);
  const head = m.pending[0];
  if (head && head.sent && head.id === resp.id && head.att === resp.att) {
    m.pending.shift();
    if (resp.ok) m.acked.add(resp.id);
    else m.notices.push({ id: resp.id, att: head.att, why: "conflict" });
  } else if (head && head.sent && head.id === resp.id) {
    m.lateAnswers += 1;
  }
  r.state = settleOptimistic(r.state, { id: resp.id, attempt: resp.att, ok: resp.ok, revision: resp.rev, value: resp.val });
}

function timeout(m: Reference, r: Real): void {
  const head = m.pending.shift()!;
  m.notices.push({ id: head.id, att: head.att, why: "failed" });
  m.timeouts += 1;
  r.state = failOptimistic(r.state, head.id, head.att);
}

function retry(m: Reference, r: Real, index: number): void {
  const [notice] = m.notices.splice(index % m.notices.length, 1);
  m.pending.push({ id: notice!.id, att: notice!.att + 1, sent: false });
  m.retries += 1;
  r.state = retryOptimistic(r.state, notice!.id);
}

function dismiss(m: Reference, r: Real, index: number): void {
  const [notice] = m.notices.splice(index % m.notices.length, 1);
  m.dismissed.add(notice!.id);
  r.state = dismissOptimistic(r.state, notice!.id);
}

function dismissOverflow(m: Reference, r: Real): void {
  for (const id of m.refused) m.dismissed.add(id);
  m.refused.clear();
  r.state = dismissOptimisticOverflow(r.state);
}

/** Any revision the server has reached, in any order and repeated: more hostile than WS-2's stream (A1). */
function push(m: Reference, r: Real, pick: number): void {
  const n = 1 + (pick % m.rev);
  m.pushed = Math.max(m.pushed, n);
  m.observe(n, m.val(n));
  r.state = observeOptimistic(r.state, n, m.val(n));
}

function otherRead(m: Reference): void {
  m.otherBase = m.rev;
  m.otherVal = m.serverVal;
}

function otherWrite(m: Reference): void {
  m.log.push(add(m.otherVal, `o${m.otherDone++}`));
  m.otherBase = m.rev;
  m.otherVal = m.serverVal;
}

/** Inputs that must change nothing: a failure for another attempt or an unsent edit, a double submit. */
function noise(m: Reference, r: Real): void {
  const before = r.state;
  for (const op of m.pending) {
    r.state = failOptimistic(r.state, op.id, op.att + 1);
    if (!op.sent) r.state = failOptimistic(r.state, op.id, op.att);
    r.state = submitOptimistic(r.state, op.id, "changed");
    r.state = retryOptimistic(r.state, op.id);
    r.state = dismissOptimistic(r.state, op.id);
  }
  for (const notice of m.notices) r.state = submitOptimistic(r.state, notice.id, "changed");
  r.state = failOptimistic(r.state, "unknown", 1);
  r.state = settleOptimistic(r.state, { id: "unknown", attempt: 1, ok: false, revision: m.base, value: ["stale"] });
  r.state = observeOptimistic(r.state, m.base, ["stale"]);
  r.state = observeOptimistic(r.state, Number.NaN, ["invalid"]);
  r.state = observeOptimistic(r.state, m.base + 0.5, ["invalid"]);
  expect(r.state).toBe(before);
}

// ---- After every action: the real state equals the reference, and the TLA+ properties hold on it. ----

function verify(m: Reference, r: Real): void {
  const s = deepFreeze(r.state);
  expect(s.revision).toBe(m.base);
  expect(s.confirmed).toEqual(m.confirmed);
  expect(s.pending.map((op) => ({ id: op.id, att: op.attempt, sent: op.sent }))).toEqual(m.pending);
  expect(s.notices.map((n) => ({ id: n.id, att: n.attempt, why: n.reason }))).toEqual(m.notices);
  expect(s.notices.every((n) => n.edit === n.id) && s.pending.every((op) => op.edit === op.id)).toBe(true);
  expect(s.refused).toBe(m.refused.size);

  const shown = optimisticView(s, add);
  const pendingIds = s.pending.map((op) => op.id);
  const noticeIds = s.notices.map((n) => n.id);
  expect(shown).toEqual(sorted(new Set([...m.confirmed, ...pendingIds])));

  // One list of broken properties and one assertion: this runs after every action of every run.
  const broken: string[] = [];
  const server = new Set(m.serverVal);
  const onScreen = new Set(shown);

  // Property 1. NoSilentRevert, AckedStaysShown, ConflictSurfaces, Bounded.
  for (const e of m.submitted) {
    const accounted = pendingIds.includes(e) || m.acked.has(e) || noticeIds.includes(e) || m.dismissed.has(e) || (m.refused.has(e) && s.refused > 0);
    if (!accounted) broken.push(`NoSilentRevert: ${e} disappeared without a notice`);
  }
  for (const e of pendingIds) if (!onScreen.has(e)) broken.push(`NoSilentRevert: pending ${e} is not shown`);
  for (const e of m.acked) if (!server.has(e) || !onScreen.has(e)) broken.push(`AckedStaysShown: ${e}`);
  for (const e of pendingIds) if (noticeIds.includes(e)) broken.push(`ConflictSurfaces: ${e} is pending and in a notice`);
  for (const n of s.notices) if (n.reason === "conflict" && !m.rejected.has(`${n.id}#${n.attempt}`)) broken.push(`ConflictSurfaces: attempt ${n.attempt} of ${n.id} was never rejected`);
  if (s.pending.length + s.notices.length > OPTIMISTIC_MAX_PENDING) broken.push("Bounded: more than the cap");
  if (s.pending.some((op, i) => op.sent && i > 0)) broken.push("only the oldest pending edit may be in flight");

  // Property 2. NoLostUpdate, Linear, BaseNeverAhead, Monotonic.
  for (const e of m.applied) if (!server.has(e)) broken.push(`NoLostUpdate: ${e}`);
  for (let o = 0; o < m.otherDone; o += 1) if (!server.has(`o${o}`)) broken.push(`NoLostUpdate: o${o}`);
  for (let n = 1; n <= m.rev; n += 1) {
    const now = m.val(n);
    if (now.length !== n || !m.val(n - 1).every((e) => now.includes(e))) broken.push(`Linear: revision ${n}`);
  }
  if (s.revision > m.rev) broken.push("BaseNeverAhead");
  if (s.revision < r.lastRevision) broken.push("Monotonic");
  r.lastRevision = s.revision;
  expect(broken).toEqual([]);
  expect(s.confirmed).toEqual(m.val(s.revision));

  // Property 3. Convergence.
  if (m.quiescent) {
    expect(shown).toEqual(m.serverVal);
    expect(s.revision).toBe(m.rev);
  }
}

/** Lets the system finish with no new user action (the TLA+ fairness): it must reach quiescence. */
function drain(m: Reference, r: Real): void {
  for (let step = 0; step < 10_000 && !m.quiescent; step += 1) {
    if (m.pending[0] && !m.pending[0].sent) send(m, r);
    else if (m.reqs.length > 0) serverReceive(m, 0);
    else if (m.resps.length > 0) deliverResp(m, r, 0, false);
    else if (m.pushed < m.rev) push(m, r, m.rev - 1);
    else break;
    verify(m, r);
  }
  expect(m.quiescent, "the system did not settle").toBe(true);
  expect(optimisticView(r.state, add)).toEqual(m.serverVal);
}

type Cmd = fc.Command<Reference, Real>;
const command = (name: string, check: (m: Readonly<Reference>) => boolean, run: (m: Reference, r: Real) => void): Cmd => ({
  check,
  run: (m, r) => { run(m, r); verify(m, r); },
  toString: () => name,
});

const index = fc.nat({ max: 7 });
const commands = {
  edit: fc.constant(command("Edit", () => true, edit)),
  send: fc.constant(command("Send", (m) => m.pending.length > 0 && !m.pending[0]!.sent, send)),
  serverReceive: index.map((i) => command(`ServerReceive(${i})`, (m) => m.reqs.length > 0, (m) => serverReceive(m, i))),
  deliverResp: fc.tuple(index, fc.boolean()).map(([i, keep]) => command(`DeliverResp(${i}, keep=${keep})`, (m) => m.resps.length > 0, (m, r) => deliverResp(m, r, i, keep))),
  timeout: fc.constant(command("Timeout", (m) => m.pending.length > 0 && m.pending[0]!.sent, timeout)),
  retry: index.map((i) => command(`Retry(${i})`, (m) => m.notices.length > 0, (m, r) => retry(m, r, i))),
  dismiss: index.map((i) => command(`Dismiss(${i})`, (m) => m.notices.length > 0, (m, r) => dismiss(m, r, i))),
  dismissOverflow: fc.constant(command("DismissOverflow", (m) => m.refused.size > 0, dismissOverflow)),
  push: index.map((i) => command(`Push(${i})`, (m) => m.rev > 0, (m, r) => push(m, r, i))),
  otherRead: fc.constant(command("OtherRead", (m) => m.otherBase !== m.rev, otherRead)),
  otherWrite: fc.constant(command("OtherWrite", (m) => m.otherBase === m.rev, otherWrite)),
  noise: fc.constant(command("Noise", () => true, noise)),
};

describe("optimistic UI reconciliation (model-based, OptimisticUi.tla)", () => {
  it("property: any interleaving of edits, responses, pushes, timeouts and a second writer keeps the three properties", () => {
    // The request path (send, receive, deliver) is listed twice so runs get past the first commit.
    const all = [...Object.values(commands), commands.send, commands.serverReceive, commands.deliverResp];
    // size "max": without it fast-check keeps runs near 10 commands, too short for a retry to meet a late answer.
    const seen = { acked: 0, conflicts: 0, timeouts: 0, retries: 0, lateAnswers: 0 };
    fc.assert(fc.property(fc.commands(all, { maxCommands: 80, size: "max" }), (cmds) => {
      const world = fresh();
      fc.modelRun(() => world, cmds);
      drain(world.model, world.real);
      const m = world.model;
      seen.acked += m.acked.size;
      seen.conflicts += m.rejected.size;
      seen.timeouts += m.timeouts;
      seen.retries += m.retries;
      seen.lateAnswers += m.lateAnswers;
    }), { numRuns: 600 });
    // Not vacuous: the runs did reach commits, conflicts, timeouts, retries and answers to older attempts.
    for (const [what, count] of Object.entries(seen)) expect(count, `no run exercised ${what}`).toBeGreaterThan(0);
  }, 60_000);

  it("property: past 32 unsaved edits a new edit is refused under a notice, never dropped silently", () => {
    const { edit: e, timeout: t, send: s, retry: rt, dismiss: d, dismissOverflow: o, serverReceive: sr, deliverResp: dr, otherWrite: ow } = commands;
    const editHeavy = [e, e, e, e, e, e, e, e, s, t, t, rt, d, o, sr, dr, ow];
    let refusals = 0;
    fc.assert(fc.property(fc.commands(editHeavy, { maxCommands: 120, size: "max" }), (cmds) => {
      const world = fresh();
      fc.modelRun(() => world, cmds);
      refusals += world.model.refusals;
      drain(world.model, world.real);
    }), { numRuns: 100 });
    expect(refusals, "no run reached the cap, so the cap was not tested").toBeGreaterThan(0);
  }, 60_000);

  it("the 33rd unsaved edit is refused under the overflow notice and the first 32 stay", () => {
    const { model: m, real: r } = fresh();
    for (let i = 0; i < OPTIMISTIC_MAX_PENDING + 1; i += 1) { edit(m, r); verify(m, r); }
    expect(r.state.pending).toHaveLength(32);
    expect(r.state.refused).toBe(1);
    expect(optimisticView(r.state, add)).not.toContain("e32");
    dismissOverflow(m, r);
    verify(m, r);
    expect(r.state.refused).toBe(0);
  });

  it("a conflicting edit returns under a notice with the other edit untouched, and Retry commits it", () => {
    const { model: m, real: r } = fresh();
    const run = (...steps: Array<() => void>) => { for (const step of steps) { step(); verify(m, r); } };
    run(() => edit(m, r), () => edit(m, r), () => send(m, r), () => otherWrite(m), () => serverReceive(m, 0), () => deliverResp(m, r, 0, true));
    expect(r.state.notices).toEqual([{ id: "e0", edit: "e0", attempt: 1, reason: "conflict" }]);
    // The user's other edit is untouched and the second writer's change shows under it.
    expect(optimisticView(r.state, add)).toEqual(["e1", "o0"]);
    run(() => send(m, r), () => serverReceive(m, 0), () => deliverResp(m, r, 1, false), () => retry(m, r, 0), () => send(m, r));
    // A repeat of the old conflict answer arrives while the retry is in flight: it must not roll it back.
    run(() => deliverResp(m, r, 0, false));
    expect(r.state.notices).toEqual([]);
    expect(r.state.pending).toEqual([{ id: "e0", edit: "e0", attempt: 2, sent: true }]);
    drain(m, r);
    expect(optimisticView(r.state, add)).toEqual(["e0", "e1", "o0"]);
    expect(m.serverVal).toEqual(["e0", "e1", "o0"]);
  });

  it("a timed-out edit returns under a notice; when it committed after all, Retry does not apply it twice", () => {
    const { model: m, real: r } = fresh();
    const run = (...steps: Array<() => void>) => { for (const step of steps) { step(); verify(m, r); } };
    run(() => edit(m, r), () => send(m, r), () => timeout(m, r));
    expect(r.state.notices).toEqual([{ id: "e0", edit: "e0", attempt: 1, reason: "failed" }]);
    expect(optimisticView(r.state, add)).toEqual([]);
    run(() => serverReceive(m, 0), () => retry(m, r, 0));
    drain(m, r);
    expect(m.log).toEqual([["e0"]]);
    expect(optimisticView(r.state, add)).toEqual(["e0"]);
  });
});
