/** The longest default terminal name, suffix included. */
export const TERMINAL_NAME_MAX_CHARS = 64;

const FALLBACK_NAME = "terminal";
const HOME_NAME = "home";
// Control characters and bidirectional overrides can disguise a name.
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

function capChars(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join("") : value;
}

function withoutTrailingSeparators(value: string): string {
  return value.replace(/[\\/]+$/, "");
}

/** The display name for a start folder, before clash handling. */
function folderName(cwd: string, home: string | undefined): string {
  const raw = cwd.trim();
  if (raw === "" || raw === "~") return HOME_NAME;
  if (home && withoutTrailingSeparators(raw) === withoutTrailingSeparators(home.trim())) return HOME_NAME;
  const segments = raw.split(/[\\/]+/).filter((segment) => segment !== "" && segment !== ".");
  if (segments[0] === "~") segments.shift();
  if (segments.length === 0) return raw.startsWith("~") ? HOME_NAME : FALLBACK_NAME;
  // A managed project's checkout lives at projects/<slug>/repo: name the terminal after the project folder,
  // not after "repo", so every project's terminal is told apart by its project.
  const last = segments[segments.length - 1]!;
  const picked = last === "repo" && segments.length >= 2 ? segments[segments.length - 2]! : last;
  const name = picked.replace(UNSAFE_NAME_CHARS, "").trim();
  if (name === "" || name === "." || name === "..") return FALLBACK_NAME;
  return capChars(name, TERMINAL_NAME_MAX_CHARS);
}

/**
 * The default name for a new terminal: the basename of the folder it starts in, then -2, -3, ... (the first free
 * one) when another terminal on the same computer already has that name, compared case-insensitively.
 *
 * `cwd` is relative to home on a Matrix computer ("projects", "projects/<slug>/repo") or absolute for a local
 * terminal; home itself ("", "~", or `options.home`) is "home". An explicitly requested name never comes here.
 */
export function terminalNameForFolder(
  cwd: string,
  takenNames: readonly string[] = [],
  options: { home?: string } = {},
): string {
  const base = folderName(cwd, options.home);
  const taken = new Set(takenNames.map((name) => name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  // Each taken name blocks at most one suffix, so one of the first taken.size + 1 suffixes is free.
  for (let n = 2; n <= taken.size + 2; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${capChars(base, TERMINAL_NAME_MAX_CHARS - suffix.length)}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}
