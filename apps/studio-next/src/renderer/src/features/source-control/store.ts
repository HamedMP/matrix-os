import type { MatrixClient } from "@matrix-os/client";
import { create } from "zustand";
import { fixtureActive } from "@/platform/launch";
import { GatewayError, gatewayPort, pullRequestFor, repoMetadata, type GatewayErrorKind, type RepoMetadata, type SourceControlCode } from "./api";
import { FIXTURE_COMMIT_MESSAGE, FIXTURE_REPO, fixturePort } from "./fixture";
import { includedPaths, keepSelection } from "./model";
import type { FileDiff, RepoRef, RepoStatus, SourceControlPort } from "./types";

/**
 * One store for every open repo (computer + project): status, the diff cache, the commit message,
 * switched-off files, viewed files and the selected file. Maps are capped; the oldest repo drops first.
 */
export type RepoPhase = "loading" | "ready" | "not-git" | "needs-update" | "error";

export interface RepoEntry {
  repo: RepoRef;
  phase: RepoPhase;
  status: RepoStatus | null;
  /** Branch facts from code-metadata when the source-control routes aren't on this computer yet. */
  meta: RepoMetadata | null;
  error: GatewayErrorKind | null;
  loadedAt: number;
  busy: "commit" | "push" | "pull" | "pr" | null;
}

export interface DiffEntry { state: "loading" | "ready" | "error"; diff: FileDiff | null }

const MAX_REPOS = 20;
const MAX_DIFFS = 120;
const PR_TTL_MS = 60_000;
const FRESH_MS = 5_000;

export const repoKey = (repo: Pick<RepoRef, "computer" | "slug">): string => `${repo.computer}:${repo.slug}`;
const diffKey = (key: string, path: string) => `${key}|${path}`;

interface State {
  repos: Record<string, RepoEntry>;
  diffs: Record<string, DiffEntry>;
  messages: Record<string, string>;
  excluded: Record<string, string[]>;
  viewed: Record<string, string[]>;
  selected: Record<string, string | null>;
  setMessage(key: string, message: string): void;
  toggleIncluded(key: string, path: string): void;
  toggleViewed(key: string, path: string): void;
  select(key: string, path: string | null): void;
}

function capped<T>(record: Record<string, T>, max: number): Record<string, T> {
  const keys = Object.keys(record);
  if (keys.length <= max) return record;
  const next = { ...record };
  for (const key of keys.slice(0, keys.length - max)) delete next[key];
  return next;
}

export const useSourceControl = create<State>((set, get) => ({
  repos: {},
  diffs: {},
  // FIXTURE: Figma's typed message on the design repo (`?fixture=figma` only).
  messages: fixtureActive("figma") ? { [repoKey(FIXTURE_REPO)]: FIXTURE_COMMIT_MESSAGE } : {},
  excluded: {},
  viewed: {},
  selected: {},
  setMessage(key, message) { set({ messages: { ...get().messages, [key]: message.slice(0, 5000) } }); },
  toggleIncluded(key, path) {
    const current = get().excluded[key] ?? [];
    set({ excluded: { ...get().excluded, [key]: current.includes(path) ? current.filter((entry) => entry !== path) : [...current, path].slice(-5000) } });
  },
  toggleViewed(key, path) {
    const current = get().viewed[key] ?? [];
    set({ viewed: { ...get().viewed, [key]: current.includes(path) ? current.filter((entry) => entry !== path) : [...current, path].slice(-5000) } });
  },
  select(key, path) { set({ selected: { ...get().selected, [key]: path } }); },
}));

const ports = new Map<string, SourceControlPort>();
let fixture: SourceControlPort | null = null;

/** The port for a repo: the Figma fixture only under `?fixture=figma` (dev builds), else the gateway. */
export function portFor(client: MatrixClient, repo: RepoRef): SourceControlPort {
  if (fixtureActive("figma")) {
    if (repoKey(repo) === repoKey(FIXTURE_REPO)) return (fixture ??= fixturePort());
  }
  const key = repoKey(repo);
  let port = ports.get(key);
  if (!port) {
    port = gatewayPort(client, repo);
    ports.set(key, port);
    if (ports.size > MAX_REPOS) ports.delete(ports.keys().next().value!);
  }
  return port;
}

function patchRepo(key: string, patch: Partial<RepoEntry>) {
  const state = useSourceControl.getState();
  const current = state.repos[key];
  if (!current) return;
  useSourceControl.setState({ repos: { ...state.repos, [key]: { ...current, ...patch } } });
}

const prCache = new Map<string, { at: number; branch: string; pr: RepoStatus["pullRequest"] }>();
const inflight = new Map<string, Promise<void>>();

/** Loads (or refreshes) a repo's status. Concurrent loads of one repo share one request. */
export function loadRepo(client: MatrixClient, repo: RepoRef, force = true): Promise<void> {
  const key = repoKey(repo);
  const running = inflight.get(key);
  if (running) return running;
  const state = useSourceControl.getState();
  const known = state.repos[key];
  // Pollers (panel, status item, tab) share one cadence: a fresh answer is reused for a few seconds.
  if (!force && known && known.phase !== "loading" && Date.now() - known.loadedAt < FRESH_MS) return Promise.resolve();
  if (!state.repos[key]) {
    useSourceControl.setState({
      repos: capped({ ...state.repos, [key]: { repo, phase: "loading", status: null, meta: null, error: null, loadedAt: Date.now(), busy: null } }, MAX_REPOS),
    });
  }
  const work = (async () => {
    try {
      const status = await portFor(client, repo).status();
      const known = prCache.get(key);
      const pullRequest = status.pullRequest ?? (known && known.branch === status.branch ? known.pr : null);
      patchRepo(key, { phase: "ready", status: { ...status, pullRequest }, error: null, loadedAt: Date.now() });
      const selected = useSourceControl.getState().selected[key] ?? null;
      const next = keepSelection(status.files, selected);
      if (next !== selected) useSourceControl.getState().select(key, next);
      if (!status.pullRequest && !fixtureActive("figma") && (!known || known.branch !== status.branch || Date.now() - known.at > PR_TTL_MS)) {
        void refreshPullRequest(client, repo, status.branch);
      }
    } catch (error: unknown) {
      const code = error instanceof GatewayError ? error.code : null;
      if (code === "not_a_repository") {
        patchRepo(key, { phase: "not-git", error: null, loadedAt: Date.now() });
        return;
      }
      const routeMissing = error instanceof GatewayError && ((error.kind === "missing" && code === null) || code === "unavailable");
      if (routeMissing) {
        // The source-control routes aren't on (or are off on) this computer: say so, with the branch facts it does have.
        try {
          const meta = await repoMetadata(client, repo);
          patchRepo(key, { phase: meta.isGitRepository ? "needs-update" : "not-git", meta, error: null, loadedAt: Date.now() });
        } catch (metaError: unknown) {
          console.warn("[source-control] code metadata failed", metaError instanceof GatewayError ? metaError.kind : "unknown");
          patchRepo(key, { phase: "error", error: metaError instanceof GatewayError ? metaError.kind : "failed", loadedAt: Date.now() });
        }
        return;
      }
      console.warn("[source-control] status failed", error instanceof GatewayError ? error.kind : error instanceof Error ? error.name : "unknown");
      patchRepo(key, { phase: "error", error: error instanceof GatewayError ? error.kind : "failed", loadedAt: Date.now() });
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, work);
  return work;
}

async function refreshPullRequest(client: MatrixClient, repo: RepoRef, branch: string) {
  const key = repoKey(repo);
  try {
    const pr = await pullRequestFor(client, repo, branch);
    prCache.set(key, { at: Date.now(), branch, pr });
    if (prCache.size > MAX_REPOS) prCache.delete(prCache.keys().next().value!);
    const entry = useSourceControl.getState().repos[key];
    if (entry?.status && entry.status.branch === branch) patchRepo(key, { status: { ...entry.status, pullRequest: pr } });
  } catch (error: unknown) {
    // No gh, no sign-in or no GitHub remote: the PR section says "No PR yet"; never an error toast.
    console.warn("[source-control] pull request lookup failed", error instanceof GatewayError ? error.kind : "unknown");
    prCache.set(key, { at: Date.now(), branch, pr: null });
  }
}

export async function loadDiff(client: MatrixClient, repo: RepoRef, path: string, force = false): Promise<void> {
  const key = diffKey(repoKey(repo), path);
  const current = useSourceControl.getState().diffs[key];
  if (current && !force && current.state !== "error") return;
  const set = (entry: DiffEntry) => useSourceControl.setState({ diffs: capped({ ...useSourceControl.getState().diffs, [key]: entry }, MAX_DIFFS) });
  set({ state: "loading", diff: current?.diff ?? null });
  try {
    set({ state: "ready", diff: await portFor(client, repo).diff(path) });
  } catch (error: unknown) {
    console.warn("[source-control] diff failed", error instanceof GatewayError ? error.kind : "unknown");
    set({ state: "error", diff: null });
  }
}

function dropDiffs(repoId: string) {
  const diffs = { ...useSourceControl.getState().diffs };
  for (const key of Object.keys(diffs)) if (key.startsWith(`${repoId}|`)) delete diffs[key];
  useSourceControl.setState({ diffs });
}

export type ActionResult = { ok: true; detail?: string } | { ok: false; kind: GatewayErrorKind; code: SourceControlCode | null };

async function act(client: MatrixClient, repo: RepoRef, busy: NonNullable<RepoEntry["busy"]>, run: () => Promise<string | undefined>): Promise<ActionResult> {
  const key = repoKey(repo);
  if (useSourceControl.getState().repos[key]?.busy) return { ok: false, kind: "busy", code: null };
  patchRepo(key, { busy });
  try {
    const detail = await run();
    dropDiffs(key);
    await loadRepo(client, repo);
    return detail ? { ok: true, detail } : { ok: true };
  } catch (error: unknown) {
    console.warn(`[source-control] ${busy} failed`, error instanceof GatewayError ? `${error.kind} ${error.code ?? ""}` : "unknown");
    void loadRepo(client, repo);
    return { ok: false, kind: error instanceof GatewayError ? error.kind : "failed", code: error instanceof GatewayError ? error.code : null };
  } finally {
    patchRepo(key, { busy: null });
  }
}

/**
 * Commits every switched-on file with the saved message; clears the message only after success.
 * Left-out files stay left out (they weren't committed), so a second Commit never sweeps them in.
 */
export function commitRepo(client: MatrixClient, repo: RepoRef): Promise<ActionResult> {
  const key = repoKey(repo);
  return act(client, repo, "commit", async () => {
    const state = useSourceControl.getState();
    const files = state.repos[key]?.status?.files ?? [];
    const paths = includedPaths(files, state.excluded[key] ?? []);
    const message = state.messages[key]?.trim() ?? "";
    if (!message || paths.length === 0) throw new GatewayError("invalid", 400, "invalid_request");
    const everything = paths.length === files.length;
    const result = await portFor(client, repo).commit(message, everything ? undefined : paths);
    useSourceControl.setState({ messages: { ...useSourceControl.getState().messages, [key]: "" } });
    return result.commitId.slice(0, 7) || undefined;
  });
}

export function pushRepo(client: MatrixClient, repo: RepoRef): Promise<ActionResult> {
  const port = portFor(client, repo);
  return act(client, repo, "push", async () => { await port.push?.(); return undefined; });
}

export function pullRepo(client: MatrixClient, repo: RepoRef): Promise<ActionResult> {
  const port = portFor(client, repo);
  return act(client, repo, "pull", async () => { await port.pull?.(); return undefined; });
}

export function createDraftPr(client: MatrixClient, repo: RepoRef): Promise<ActionResult> {
  const port = portFor(client, repo);
  return act(client, repo, "pr", async () => {
    const pr = await port.createDraftPullRequest?.();
    return pr ? `#${pr.number}` : undefined;
  });
}

const CODE_COPY: Partial<Record<SourceControlCode, string>> = {
  not_a_project: "This project isn't on that computer any more.",
  not_a_repository: "This project isn't a git repository.",
  nothing_to_commit: "Nothing to commit.",
  identity_missing: "Set your git name and email on this computer first.",
  no_remote: "This project has no remote to push to.",
  push_rejected: "Push was rejected. Pull first, then push.",
  pull_conflict: "Pull hit a conflict. Resolve it in a terminal.",
  busy: "Git is busy on this project. Try again in a moment.",
  unavailable: "Source control is off on this computer.",
  invalid_request: "Write a message and pick at least one file.",
};

/** Short, generic copy per failure; never server text. */
export function failureCopy(kind: GatewayErrorKind, code: SourceControlCode | null = null): string {
  const known = code ? CODE_COPY[code] : undefined;
  if (known) return known;
  switch (kind) {
    case "unreachable": return "This computer didn't answer.";
    case "conflict": return "Git refused it. Pull first, then try again.";
    case "auth": return "Sign in to GitHub on this computer first.";
    case "busy": return "Still working on the last one.";
    case "missing": return "This computer needs an update for that.";
    case "invalid": return "Write a message and pick at least one file.";
    default: return "That didn't work. Try again.";
  }
}
