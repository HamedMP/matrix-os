import type { CommandKind } from "@matrix-os/contracts/agents-mission";

/**
 * CommandKindClassifier (spec 2782 MC-5.1): a pure function over one command line from the harness's
 * structured tool input, never terminal output. Compound commands, sudo, redirection, substitution and
 * path escapes are `unknown`, which never matches a rule. Hard-deny kinds can only be approved once.
 */
export type HardDenyKind = "git_push_protected" | "git_merge_pr" | "git_force_push" | "deploy_publish" | "kill_pattern" | "secrets_change" | "spend_money";
export type Classified = { kind: CommandKind; hardDeny: null; argv: string[] } | { kind: null; hardDeny: HardDenyKind; argv: string[] };

const MAX_COMMAND = 2_000;
const COMPOUND = /&&|\|\||[;|`<>]|\$\(|\bsudo\b|(^|\s)\.\.\//;
const PROTECTED = /^(main|master|release\/.*|production)$/;

function tokens(command: string): string[] {
  return command.trim().split(/\s+/).filter(Boolean).slice(0, 32);
}

function hardDeny(argv: readonly string[], raw: string): HardDenyKind | null {
  const [cmd, sub, ...rest] = argv;
  if (cmd === "git" && sub === "push") {
    if (rest.some((arg) => arg === "--force" || arg === "-f" || arg.startsWith("--force-with-lease") || arg.startsWith("+"))) return "git_force_push";
    if (rest.some((arg) => PROTECTED.test(arg.split(":").at(-1) ?? ""))) return "git_push_protected";
  }
  if (cmd === "gh" && sub === "pr" && rest[0] === "merge") return "git_merge_pr";
  if (cmd === "gh" && sub === "stack" && rest[0] === "merge") return "git_merge_pr";
  if (cmd === "pkill" || cmd === "killall") return "kill_pattern";
  if ((cmd === "npm" || cmd === "pnpm" || cmd === "bun") && (sub === "publish" || sub === "deploy")) return "deploy_publish";
  if (cmd === "vercel" || cmd === "wrangler" || cmd === "flyctl" || cmd === "gcloud" || cmd === "matrix-update") return "deploy_publish";
  if (cmd === "hcloud" && sub === "server" && rest[0] === "create") return "spend_money";
  if (cmd === "stripe" || /\b(checkout|purchase)\b/.test(raw)) return "spend_money";
  if (/(^|\s|\/)\.env(\.|\s|$)|secrets?\b|credentials|\bgh\s+secret\b|id_(rsa|ed25519)/.test(raw)) return "secrets_change";
  return null;
}

function kindOf(argv: readonly string[]): CommandKind {
  const [cmd, sub, third] = argv;
  if (!cmd) return "unknown";
  const pm = cmd === "pnpm" || cmd === "npm" || cmd === "bun" || cmd === "yarn";
  if (pm && (sub === "test" || sub === "vitest" || (sub === "exec" && third === "vitest") || (sub === "run" && third?.startsWith("test")))) return "run_tests";
  if (cmd === "vitest" || cmd === "jest" || cmd === "pytest" || (cmd === "cargo" && sub === "test") || (cmd === "go" && sub === "test")) return "run_tests";
  if (pm && (sub === "install" || sub === "i" || sub === "add")) return argv.includes("--frozen-lockfile") || argv.includes("ci") ? "install_deps_frozen" : "install_deps";
  if (cmd === "npm" && sub === "ci") return "install_deps_frozen";
  if (pm && (sub === "lint" || sub === "format" || (sub === "run" && (third === "lint" || third === "format")))) return "lint_format";
  if (cmd === "eslint" || cmd === "prettier" || cmd === "biome") return "lint_format";
  if (pm && (sub === "build" || sub === "typecheck" || (sub === "run" && (third?.startsWith("build") || third === "typecheck")))) return "build";
  if (cmd === "tsc" || (cmd === "cargo" && sub === "build") || (cmd === "go" && sub === "build")) return "build";
  if (pm && sub === "run") return "run_script";
  if (cmd === "git" && (sub === "status" || sub === "diff" || sub === "log" || sub === "show" || sub === "branch" || sub === "fetch")) return "git_read";
  if (cmd === "git" && sub === "commit") return "git_commit_own_branch";
  if (cmd === "git" && sub === "push") return "git_push_own_branch";
  if (cmd === "curl" || cmd === "wget") return argv.some((arg) => arg === "-X" || arg === "--data" || arg === "-d" || arg === "-o" || arg === "-O") ? "unknown" : "network_read";
  if (cmd === "cat" || cmd === "ls" || cmd === "rg" || cmd === "grep" || cmd === "head" || cmd === "tail") return "read_outside_worktree";
  return "unknown";
}

export function classifyCommand(command: string): Classified {
  const raw = command.slice(0, MAX_COMMAND);
  const argv = tokens(raw);
  const deny = hardDeny(argv, raw);
  if (deny) return { kind: null, hardDeny: deny, argv };
  if (COMPOUND.test(raw) || command.length > MAX_COMMAND) return { kind: "unknown", hardDeny: null, argv };
  return { kind: kindOf(argv), hardDeny: null, argv };
}

/** True when `argv` starts with every token of `prefix` (`**` and trailing `*` match the rest of a token). */
export function prefixMatches(prefix: readonly string[], argv: readonly string[]): boolean {
  if (prefix.length > argv.length) return false;
  return prefix.every((token, index) => {
    const arg = argv[index]!;
    if (token.endsWith("**")) return arg.startsWith(token.slice(0, -2));
    if (token.endsWith("*")) return arg.startsWith(token.slice(0, -1)) && !arg.slice(token.length - 1).includes("/");
    return arg === token;
  });
}

/** The bridge keeps 190 characters of the command after `Tool: ` (approval-bridge `describePermissionRequest`). */
const SUMMARY_DETAIL_MAX = 190;
const SHELL_TOOLS = /^(bash|shell|exec_command|run_shell_command|local_shell)\s*:\s*/i;
const LINES_SUFFIX = / · \d+ lines$/;

/**
 * Classifies an approval's display summary (`Bash: git push origin main`, `Edit: path · 12 lines`). Hard denies are
 * checked on the whole text, so a summarized push is still locked. Only a complete one-line shell command is ruleable:
 * a multi-line, possibly truncated or non-shell summary is `unknown` for rules.
 */
export function classifySummary(summary: string): Classified & { ruleable: boolean } {
  const tool = SHELL_TOOLS.exec(summary);
  const multiLine = LINES_SUFFIX.test(summary);
  const command = tool ? summary.slice(tool[0].length).replace(LINES_SUFFIX, "") : summary;
  const classified = classifyCommand(command);
  if (classified.hardDeny) return { ...classified, ruleable: false };
  const complete = Boolean(tool) && !multiLine && command.length < SUMMARY_DETAIL_MAX;
  return complete ? { ...classified, ruleable: classified.kind !== "unknown" } : { kind: "unknown", hardDeny: null, argv: classified.argv, ruleable: false };
}
