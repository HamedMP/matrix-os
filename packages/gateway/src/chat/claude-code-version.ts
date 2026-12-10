/**
 * One Claude Code version policy for every native Chat check (protocol probe, session control,
 * idle recovery, routine hooks and the Gmail route).
 *
 * The native protocol facts Matrix relies on (initialize with host hook callbacks and a
 * `hooks_applied` ACK, `mcp_set_servers`, the `claude_code_version` init frame, held prompts,
 * command lifecycle frames and the JSONL transcript) were reviewed on 2.1.317 and are stable
 * across the 2.1 line. A build qualifies when it is a 2.1 release at or above that floor;
 * the live handshake must still prove the hook ACK before any native feature is used.
 * A new minor or major line, a pre-release suffix or any malformed value fails closed.
 */
const VERSION = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,5})$/;
const FAMILY = { major: 2, minor: 1 } as const;
const NATIVE_FLOOR_PATCH = 317;
/** Reviewed pre-floor builds that only the routine hook (Bash callback rewrite) supports. */
const ROUTINE_LEGACY_VERSIONS: ReadonlySet<string> = new Set(["2.1.240", "2.1.280"]);
/** The Claude Code CLI harness id in Gmail route identities and reviewed profiles. */
export const CLAUDE_CODE_HARNESS_ID = "claude-code-cli";
const HARNESS_REVISION_PREFIX = "claude-code-";
/** Writer stamp for synthetic recovery transcripts; every qualified build reads this format. */
export const CLAUDE_CODE_TRANSCRIPT_VERSION = "2.1.317";

function parse(value: unknown): { major: number; minor: number; patch: number } | null {
  if (typeof value !== "string") return null;
  const match = VERSION.exec(value);
  return match ? { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) } : null;
}

/** True for a 2.1 build at or above the reviewed native floor. */
export function isNativeClaudeCodeVersion(value: unknown): value is string {
  const version = parse(value);
  return !!version && version.major === FAMILY.major && version.minor === FAMILY.minor && version.patch >= NATIVE_FLOOR_PATCH;
}

/** Routine hooks additionally keep the two reviewed pre-floor builds. */
export function isRoutineClaudeCodeVersion(value: unknown): value is string {
  return isNativeClaudeCodeVersion(value) || (typeof value === "string" && ROUTINE_LEGACY_VERSIONS.has(value));
}

/** The version from exactly one `<version> (Claude Code)` line, or null. */
export function parseClaudeCodeVersionOutput(output: string): string | null {
  const match = /^([0-9.]{1,24}) \(Claude Code\)\n?$/.exec(output);
  return match && parse(match[1]) ? match[1]! : null;
}

/** The Gmail route identity revision for an observed, qualified build. */
export function claudeCodeHarnessRevision(version: string): string {
  if (!isNativeClaudeCodeVersion(version)) throw new Error("Unqualified Claude Code version");
  return `${HARNESS_REVISION_PREFIX}${version}`;
}

function revisionVersion(revision: string): string | null {
  if (!revision.startsWith(HARNESS_REVISION_PREFIX)) return null;
  const version = revision.slice(HARNESS_REVISION_PREFIX.length);
  return isNativeClaudeCodeVersion(version) ? version : null;
}

/** The patch of a qualified Claude Code harness revision, for choosing the closest reviewed profile. */
export function claudeHarnessRevisionPatch(revision: string): number | null {
  return parse(revisionVersion(revision))?.patch ?? null;
}

/** A reviewed revision covers the observed one when both are qualified builds of the same
 * family and the observed build is the reviewed one or later. Never covers an older build. */
export function claudeHarnessRevisionCovers(reviewed: string, observed: string): boolean {
  const from = parse(revisionVersion(reviewed)), to = parse(revisionVersion(observed));
  return !!from && !!to && from.major === to.major && from.minor === to.minor && to.patch >= from.patch;
}
