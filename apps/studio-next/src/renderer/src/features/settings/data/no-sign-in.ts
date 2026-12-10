/**
 * Access sources the gateway reports with `localObservation.state = "not_required"` (e.g. OpenCode's
 * free Big Pickle route): they need no sign-in. This branch's contracts don't list that state yet, so
 * `tolerateSnapshot` reads it as "unknown" for parsing and records the ids here, so the harness row can
 * say "Ready · no sign-in needed" instead of "Set up". Bounded: replaced on every snapshot read.
 */
const MAX = 64;
let ids: ReadonlySet<string> = new Set();

export function recordNoSignIn(next: Iterable<string>): void {
  ids = new Set([...next].slice(0, MAX));
}

export function noSignInSources(): ReadonlySet<string> {
  return ids;
}
