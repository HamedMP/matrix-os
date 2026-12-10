/**
 * Start work, attach and detach terminals, git and pull request state (spec
 * 2699 sections 3 and 4). Start work crosses subsystems, so it is not one
 * transaction: every step is idempotent and the task records what succeeded,
 * so a retry with the same `clientRequestId` resumes instead of duplicating.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  TASK_LIMITS, TaskBranchSchema,
  type AttachableSession, type ProjectTask, type StartTaskBodySchema, type TaskGitSummary, type TaskSession,
} from "@matrix-os/contracts/project-tasks";
import type { z } from "zod/v4";
import { ProjectFenceError } from "../collaboration/project-fence.js";
import type { RequestPrincipal } from "../request-principal.js";
import { ProjectTaskError } from "./errors.js";
import { PullRequestCache } from "./pr-cache.js";
import { DEFAULT_AUTOMATION, type TaskRow } from "./repository.js";
import type { ProjectTaskService, TaskCaller, BoardContext } from "./service.js";
import { toTaskSession } from "./service.js";
import { TaskPortUnavailableError, type PullRequestLookup, type TaskSessionPorts, type TaskWorktree } from "./session-ports.js";
import type { OwnerScope } from "../state-ops.js";
import { AUTOMATION_ACTOR, type ProjectTaskSessionRepository, type SessionLinkInput } from "./sessions.js";

type StartTaskBody = z.output<typeof StartTaskBodySchema>;
/** Runs one board write behind the shared-project fence. */
export type WriteAdmission = <T>(run: () => Promise<T>) => Promise<T>;
/** The same for callers without a route: the caller and project are named. */
type ProjectWriteAdmission = <T>(caller: TaskCaller, projectId: string, run: () => Promise<T>) => Promise<T>;
/** Tasks that came from a chat, not from the board: their chats keep running in the project folder and need no brief. */
const NO_WORKTREE_CREATORS: ReadonlySet<string> = new Set(["system:chat", "system:backfill"]);
const BRANCH_MAX = 60;
const ATTACHABLE_MAX = 200;
const SUPPORTED_HARNESSES = new Set(["claude", "codex", "opencode", "pi"]);

/** `task/<key>-<title slug>`, lowercase, at most 60 characters, built only by the server. */
export function taskBranchName(key: string, title: string): string {
  const slug = `${key}-${title}`.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const branch = `task/${slug}`.slice(0, BRANCH_MAX).replace(/[-./]+$/, "");
  return TaskBranchSchema.parse(branch);
}

/** The first message: key, title and description, then the caller's own text. */
export function firstMessageText(task: Pick<ProjectTask, "key" | "title" | "description">, message?: string): string {
  return [`${task.key}: ${task.title}`, task.description.trim(), message?.trim() ?? ""].filter(Boolean).join("\n\n");
}

/** A user message holds 24,000 characters of text; the brief takes at most 16,000, leaving room for the message. */
const BRIEF_MAX = 16_000;
const BRIEF_SHORTENED = "\n\n[Description shortened. The task on the board has all of it.]";

/** The task's key, title and description, sent ahead of the first message typed in its chat. */
export function taskBrief(task: Pick<ProjectTask, "key" | "title" | "description">): string {
  const brief = firstMessageText(task);
  if (brief.length <= BRIEF_MAX) return brief;
  return `${brief.slice(0, BRIEF_MAX - BRIEF_SHORTENED.length).replace(/[\uD800-\uDBFF]$/, "")}${BRIEF_SHORTENED}`;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex");
}

function parseTerminalRef(ref: string): { workspaceId: string; tabId: string } | null {
  const [prefix, workspaceId, tabId] = ref.split(".");
  return prefix === "term" && workspaceId && tabId ? { workspaceId, tabId } : null;
}

export interface ProjectTaskWorkOptions {
  tasks: ProjectTaskService;
  sessions: ProjectTaskSessionRepository;
  ports: TaskSessionPorts;
  cache?: PullRequestCache;
  /** Clock for pull request observations; refreshes are ordered by when they were observed. */
  now?: () => Date;
}

export interface StartResult {
  task: ProjectTask;
  /** The attached terminal; null for a chat start (the chat is `task.chatId`). */
  session: TaskSession | null;
  firstMessage?: string;
}

export class ProjectTaskWork {
  private readonly cache: PullRequestCache;
  private readonly now: () => Date;

  constructor(private readonly options: ProjectTaskWorkOptions) {
    this.cache = options.cache ?? new PullRequestCache();
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Start work. `kind: "chat"` prepares the task's own chat: the worktree and
   * branch, the chat's default root bound to that worktree, and the first
   * message (sent when a model is selected, otherwise returned for the
   * composer). `kind: "terminal"` attaches a new terminal tab to the task.
   */
  async start(caller: TaskCaller, slug: string, taskId: string, body: StartTaskBody, principal?: RequestPrincipal): Promise<StartResult> {
    const { tasks, sessions } = this.options;
    const context = await tasks.open(caller, slug);
    let row = await tasks.requireRow(context, taskId);
    if (body.kind === "terminal" && body.harness && !SUPPORTED_HARNESSES.has(body.harness)) throw new ProjectTaskError("invalid_request");
    if (body.kind === "chat" && !row.chat_id) throw new ProjectTaskError("task_session_unavailable");
    const requestId = body.clientRequestId ?? `req_${randomUUID()}`;
    const seed = digest(context.scope.ownerId, taskId, requestId);
    const view = await tasks.task(context, row);

    // A retried terminal start whose link already landed skips straight to the remaining steps.
    let link = body.kind === "terminal" ? await sessions.findByStartRequest(context.scope, taskId, requestId) : undefined;
    // Closed tabs do not count toward the limit; a full task drops them to make room.
    const prune = view.sessions.filter((session) => session.unavailable).map((session) => session.ref);
    if (body.kind === "terminal" && !link && view.sessions.length - prune.length >= TASK_LIMITS.sessions) throw new ProjectTaskError("task_limit_reached");

    const root = await this.port(() => this.options.ports.projectRoot.resolve(context.project, caller.ownerScope));
    if (!root) throw new ProjectTaskError("task_session_unavailable");
    let worktree: TaskWorktree | null = null;
    const worktreeMode = body.worktree ?? (context.project.worktreePerTask === false && !row.worktree_id ? "none" : "new");
    if (worktreeMode !== "none" && !root.git && context.project.worktreePerTask) throw new ProjectTaskError("task_session_unavailable");
    if (root.git && worktreeMode !== "none") {
      worktree = row.worktree_id ? await this.port(() => this.options.ports.worktrees.get({
        projectSlug: slug, ownerScope: caller.ownerScope, worktreeId: row.worktree_id!,
      })) : null;
      if (!worktree && worktreeMode === "existing") throw new ProjectTaskError("invalid_request");
      // An imported task can carry a worktree without its branch; PR work needs the branch.
      if (worktree && !row.branch) row = await this.recordBranch(context, row, worktree);
      if (!worktree) ({ row, worktree } = await this.createWorktree(context, caller, row, view, root.path));
    }
    const cwd = worktree?.path ?? root.path;
    const title = `${view.key} ${view.title}`.slice(0, 160);
    const text = firstMessageText(view, body.message);
    let sent = false;

    if (body.kind === "chat") {
      const chatId = row.chat_id!;
      // The chat's later turns run where this start runs: the worktree, or the project folder (no saved default).
      const bound = worktree;
      await this.port(() => bound
        ? this.options.ports.chats.bindWorktree(caller.ownerScope, chatId, { projectId: context.project.id, worktreeId: bound.id })
        : this.options.ports.chats.clearWorktree(caller.ownerScope, chatId));
      // This start chose where the chat runs; its first message does not choose again.
      await sessions.decideRoot(context.scope, taskId);
      if (body.selection && principal) {
        try {
          const revision = await this.port(() => this.options.ports.chats.revision(caller.ownerScope, chatId));
          if (revision === null) throw new ProjectTaskError("task_session_unavailable");
          // No root named: admission uses the default bound above, or the project for a Provider without worktrees.
          await this.options.ports.chats.admitFirstTurn({
            principal, ownerScope: caller.ownerScope, chatId, baseRevision: revision,
            clientRequestId: `req_turn_${seed.slice(0, 40)}`, text, selection: body.selection,
          });
          sent = true;
        } catch (error: unknown) {
          // The chat exists; the composer gets the text instead.
          console.warn("[project-tasks] first turn not admitted", error instanceof Error ? error.name : typeof error);
        }
      }
    } else if (!link) {
      const { workspaceId } = await this.port(() => this.options.ports.terminals.ensureWorkspace(context.project.id));
      const { tabId } = await this.port(() => this.options.ports.terminals.createTab({
        workspaceId, tabId: `tt_${seed.slice(0, 32)}`, name: title, cwd,
        env: { MATRIX_TASK_ID: taskId, MATRIX_PROJECT_ID: context.project.id },
        ...(body.harness ? { harness: body.harness } : {}),
      }));
      const input: SessionLinkInput = {
        ref: `term.${workspaceId}.${tabId}`, kind: "terminal", title, startRequestId: requestId, prune,
        ...(body.harness ? { harness: body.harness } : {}),
      };
      link = (await sessions.link(context.scope, taskId, input, caller.actor, "session_started")).row;
    }

    if (context.board.automation.startMovesToInProgress ?? DEFAULT_AUTOMATION.startMovesToInProgress) {
      // Once per start request: a retry of a finished start leaves a later person move alone.
      await sessions.advance(context.scope, taskId, ["backlog", "todo"], "in_progress", { onceKey: digest(seed, "start-move") });
    }
    const task = await tasks.task(context, await tasks.requireRow(context, taskId));
    await tasks.signal("task.updated", context, task);
    const session: TaskSession | null = link
      ? task.sessions.find((candidate) => candidate.ref === link!.session_ref) ?? toTaskSession(link, "idle")
      : null;
    return { task, session, ...(sent ? {} : { firstMessage: text }) };
  }

  /**
   * Before a task chat's first message: a task created on the board (or by an agent or the CLI) gets its
   * worktree and branch, and its chat runs there. Chats started directly stay in the project folder, as does
   * a task whose start already chose a root. A failure is thrown and the message is refused: running it in the
   * project folder would use up the only attempt and leave the task without a branch. Sending again retries.
   *
   * Returns the task's brief for the agent, or null when the chat needs none: a start already sent it, or the
   * chat is not a board task. `worktree: false` (a Provider without worktrees, or a turn naming its root)
   * only returns the brief.
   */
  async prepareFirstTurn(
    ownerScope: OwnerScope, chatId: string,
    admitWrite: ProjectWriteAdmission = (_caller, _projectId, run) => run(),
    { worktree: prepareWorktree = true }: { worktree?: boolean } = {},
  ): Promise<string | null> {
    const { tasks, sessions, ports } = this.options;
    const found = await tasks.forChat(ownerScope, chatId);
    if (!found || NO_WORKTREE_CREATORS.has(found.row.created_by) || await sessions.rootDecided(found.scope, found.row.id)) return null;
    const caller: TaskCaller = { ownerScope, actor: AUTOMATION_ACTOR };
    if (prepareWorktree) {
      const decided = await admitWrite(caller, found.scope.projectId, async () => {
        // A start may have chosen the root, and sent the brief, while this waited for admission.
        if (await sessions.rootDecided(found.scope, found.row.id)) return true;
        const context = await tasks.open(caller, found.slug);
        let row = await tasks.requireRow(context, found.row.id);
        if (context.project.worktreePerTask === false && !row.worktree_id) return false;
        const root = await this.port(() => ports.projectRoot.resolve(context.project, ownerScope));
        if (!root?.git && context.project.worktreePerTask) throw new ProjectTaskError("task_session_unavailable");
        if (!root?.git) return false;
        let worktree = row.worktree_id
          ? await this.port(() => ports.worktrees.get({ projectSlug: found.slug, ownerScope, worktreeId: row.worktree_id! }))
          : null;
        if (worktree && !row.branch) row = await this.recordBranch(context, row, worktree);
        if (!worktree) ({ row, worktree } = await this.createWorktree(context, caller, row, await tasks.task(context, row), root.path));
        const bound = worktree;
        await this.port(() => ports.chats.bindWorktree(ownerScope, chatId, { projectId: context.project.id, worktreeId: bound.id }));
        await this.changed(context, row.id);
        return false;
      });
      if (decided) return null;
    }
    const context = await tasks.open(caller, found.slug);
    return taskBrief(await tasks.task(context, await tasks.requireRow(context, found.row.id)));
  }

  /** Attach a terminal tab of the project; a task's chat is the task itself, so chats are never attached. */
  async attach(caller: TaskCaller, slug: string, taskId: string, ref: string): Promise<ProjectTask> {
    const context = await this.options.tasks.open(caller, slug);
    const view = await this.options.tasks.task(context, await this.options.tasks.requireRow(context, taskId));
    const prune = view.sessions.filter((session) => session.unavailable).map((session) => session.ref);
    const parsed = parseTerminalRef(ref);
    if (!parsed) throw new ProjectTaskError("invalid_request");
    const tabs = await this.port(() => this.options.ports.terminals.listForProject(context.project.id));
    const title = tabs.find((tab) => tab.workspaceId === parsed.workspaceId && tab.tabId === parsed.tabId)?.name;
    if (!title) throw new ProjectTaskError("task_session_not_found");
    await this.options.sessions.link(context.scope, taskId, { ref, kind: "terminal", title: title.slice(0, 200) || ref, prune }, caller.actor, "session_attached");
    return this.changed(context, taskId);
  }

  async detach(caller: TaskCaller, slug: string, taskId: string, ref: string): Promise<ProjectTask> {
    const context = await this.options.tasks.open(caller, slug);
    await this.options.sessions.unlink(context.scope, taskId, ref, caller.actor);
    return this.changed(context, taskId);
  }

  /** The project's terminal tabs that no task owns yet, at most 200. */
  async attachable(caller: TaskCaller, slug: string): Promise<AttachableSession[]> {
    const context = await this.options.tasks.open(caller, slug);
    const tabs = await this.port(() => this.options.ports.terminals.listForProject(context.project.id));
    const free: AttachableSession[] = [];
    // Linked tabs are dropped before the limit, a bounded batch at a time, so free tabs later in the list still show.
    for (let start = 0; start < tabs.length && free.length < ATTACHABLE_MAX; start += ATTACHABLE_MAX * 2) {
      const batch = tabs.slice(start, start + ATTACHABLE_MAX * 2)
        .map((tab) => ({ ref: `term.${tab.workspaceId}.${tab.tabId}`, kind: "terminal" as const, title: tab.name.slice(0, 200) || "Terminal" }));
      const bound = await this.options.sessions.boundRefs(context.scope, batch.map((candidate) => candidate.ref));
      free.push(...batch.filter((candidate) => !bound.has(candidate.ref)));
    }
    return free.slice(0, ATTACHABLE_MAX);
  }

  /**
   * Branch, working-tree state and the pull request summary, refreshed through
   * the bounded cache. Storing the summary (and its automation) is a write, so
   * it runs through `admitWrite`; when the project fence refuses it, the read is
   * still served and nothing is stored.
   */
  async git(caller: TaskCaller, slug: string, taskId: string, admitWrite: WriteAdmission = (run) => run()): Promise<{ git: TaskGitSummary; task: ProjectTask }> {
    const context = await this.options.tasks.open(caller, slug);
    const row = await this.options.tasks.requireRow(context, taskId);
    const checkout = await this.checkout(context, caller, row);
    const cwd = checkout?.path ?? null;
    const local = checkout?.own
      ? await this.port(async () => this.options.ports.git.summary({ cwd: checkout.path, defaultBranch: await this.defaultBranch(context, checkout.path) }))
      : null;
    // Without a checkout nothing was looked up, so the stored summary stays; only a lookup can say there is no PR.
    let lookup: PullRequestLookup = cwd ? { status: "ok", pullRequest: null } : { status: "unavailable" };
    // When the answer was observed: a lookup that started before a newer stored answer is stale.
    let observedAt = this.now();
    if (cwd && row.branch) {
      const key = this.cacheKey(context, taskId, row.branch);
      const cached = this.cache.getObserved(key);
      if (cached) {
        lookup = cached.value;
        observedAt = new Date(cached.observedAt);
      } else {
        // Only a fresh lookup is cached, so frequent reads cannot keep extending the 60 s expiry.
        lookup = await this.options.ports.pullRequests.find({ cwd, branch: row.branch });
        this.cache.set(key, lookup, observedAt.getTime());
      }
    }
    let stored: { task: ProjectTask; stale: boolean };
    try {
      stored = await this.storeLookup(context, row, lookup, observedAt, admitWrite);
    } catch (error: unknown) {
      if (!(error instanceof ProjectFenceError)) throw error;
      console.warn("[project-tasks] pull request summary not stored", error.code);
      stored = { task: await this.options.tasks.task(context, row), stale: false };
    }
    return { git: this.summary(row.branch, local, lookup, stored.task, stored.stale), task: stored.task };
  }

  async openPullRequest(caller: TaskCaller, slug: string, taskId: string, draft: boolean): Promise<{ git: TaskGitSummary; task: ProjectTask }> {
    const context = await this.options.tasks.open(caller, slug);
    let row = await this.options.tasks.requireRow(context, taskId);
    const checkout = row.worktree_id ? await this.checkout(context, caller, row) : null;
    if (checkout?.worktree && !row.branch) row = await this.recordBranch(context, row, checkout.worktree);
    const cwd = checkout?.path;
    if (!cwd || !row.branch) throw new ProjectTaskError("invalid_request");
    const view = await this.options.tasks.task(context, row);
    const baseBranch = await this.defaultBranch(context, cwd);
    const lookup = await this.options.ports.pullRequests.open({
      cwd, branch: row.branch, baseBranch, draft,
      title: `${view.key}: ${view.title}`.slice(0, 256),
      body: [view.description.trim().slice(0, 20_000), `Board task ${view.key}.`].filter(Boolean).join("\n\n"),
    });
    // Observed once opening returns: the new PR exists from then on, so lookups started earlier are older.
    const observedAt = this.now();
    const key = this.cacheKey(context, taskId, row.branch);
    if (lookup.status === "ok") this.cache.set(key, lookup, observedAt.getTime()); else this.cache.delete(key);
    const local = checkout.own ? await this.port(() => this.options.ports.git.summary({ cwd, defaultBranch: baseBranch })) : null;
    const { task, stale } = await this.storeLookup(context, row, lookup, observedAt);
    return { git: this.summary(row.branch, local, lookup, task, stale), task };
  }

  // -------------------------------------------------------------------------

  private summary(branch: string | null, local: { dirty: boolean; ahead: number; behind: number; changedFiles: number } | null, lookup: PullRequestLookup, task: ProjectTask, stale = false): TaskGitSummary {
    return {
      branch,
      dirty: local?.dirty ?? false,
      ahead: local?.ahead ?? 0,
      behind: local?.behind ?? 0,
      changedFiles: local?.changedFiles ?? 0,
      // A stale lookup lost to a newer stored summary, which is what the task now shows.
      pullRequest: lookup.status === "ok" && !stale ? lookup.pullRequest : task.pullRequest,
      prStatus: lookup.status,
    };
  }

  /**
   * Store a fresh lookup on the task (with forward-only automation); an unavailable lookup keeps the stored summary.
   * `stale` says a newer summary was already stored, so the caller shows the stored one instead of this lookup.
   */
  private async storeLookup(
    context: BoardContext, row: TaskRow, lookup: PullRequestLookup, observedAt: Date, admitWrite: WriteAdmission = (run) => run(),
  ): Promise<{ task: ProjectTask; stale: boolean }> {
    if (lookup.status !== "ok" || (lookup.pullRequest === null && row.pr_number === null)) {
      return { task: await this.options.tasks.task(context, row), stale: false };
    }
    const pullRequest = lookup.pullRequest;
    const { row: stored, changed, stale } = await admitWrite(() => this.options.sessions.storePullRequest(
      context.scope, row.id, pullRequest, { ...DEFAULT_AUTOMATION, ...context.board.automation }, observedAt,
    ));
    const task = await this.options.tasks.task(context, stored);
    if (changed) await this.options.tasks.signal("task.updated", context, task);
    return { task, stale };
  }

  /**
   * Where to run git for the task. `own` says the checkout is the task's: its worktree, or the project
   * folder for a task that never had a worktree or branch. Otherwise (worktree removed, branch only) the
   * project folder still answers PR lookups, but its changes are not the task's.
   */
  private async checkout(
    context: BoardContext, caller: TaskCaller, row: TaskRow,
  ): Promise<{ path: string; own: boolean; worktree?: TaskWorktree } | null> {
    if (row.worktree_id) {
      const worktree = await this.port(() => this.options.ports.worktrees.get({
        projectSlug: context.slug, ownerScope: caller.ownerScope, worktreeId: row.worktree_id!,
      }));
      if (worktree) return { path: worktree.path, own: true, worktree };
    }
    const root = await this.port(() => this.options.ports.projectRoot.resolve(context.project, caller.ownerScope));
    return root?.git ? { path: root.path, own: !row.worktree_id && !row.branch } : null;
  }

  /** Create (or find) the task's worktree on its own branch and record both; a concurrent start's worktree wins. */
  private async createWorktree(
    context: BoardContext, caller: TaskCaller, current: TaskRow, view: ProjectTask, rootPath: string,
  ): Promise<{ row: TaskRow; worktree: TaskWorktree }> {
    const { ownerScope } = caller;
    const branch = current.branch ?? taskBranchName(view.key, view.title);
    const baseRef = await this.defaultBranch(context, rootPath);
    const ensured = await this.port(() => this.options.ports.worktrees.ensure({ projectSlug: context.slug, ownerScope, branch, baseRef }));
    const row = await this.options.sessions.recordWorktree(context.scope, current.id, ensured.id, ensured.branch, current.worktree_id);
    const worktree = row.worktree_id === ensured.id ? ensured : await this.port(() => this.options.ports.worktrees.get({
      projectSlug: context.slug, ownerScope, worktreeId: row.worktree_id!,
    })) ?? ensured;
    return { row, worktree };
  }

  /** Save the branch of the task's existing worktree; a branch the board cannot use is left unset. */
  private async recordBranch(context: BoardContext, row: TaskRow, worktree: TaskWorktree): Promise<TaskRow> {
    if (!TaskBranchSchema.safeParse(worktree.branch).success) return row;
    return this.options.sessions.recordWorktree(context.scope, row.id, worktree.id, worktree.branch);
  }

  /** The project's configured default branch, else the repository's (remote, then local), else `main`. */
  private async defaultBranch(context: BoardContext, cwd: string): Promise<string> {
    let configured = context.project.defaultBranch;
    if (!configured) {
      try {
        configured = await this.options.ports.git.defaultBranch(cwd) ?? undefined;
      } catch (error: unknown) {
        console.warn("[project-tasks] remote default branch lookup failed", error instanceof Error ? error.name : typeof error);
      }
    }
    return configured && TaskBranchSchema.safeParse(configured).success ? configured : "main";
  }

  private cacheKey(context: BoardContext, taskId: string, branch: string): string {
    return `${context.scope.ownerId}\u0000${context.scope.projectId}\u0000${taskId}\u0000${branch}`;
  }

  private async changed(context: BoardContext, taskId: string): Promise<ProjectTask> {
    const task = await this.options.tasks.task(context, await this.options.tasks.requireRow(context, taskId));
    await this.options.tasks.signal("task.updated", context, task);
    return task;
  }

  /** Port failures become the generic `task_session_unavailable`; board errors pass through. */
  private async port<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      if (error instanceof ProjectTaskError) throw error;
      console.warn("[project-tasks] session port failed", error instanceof TaskPortUnavailableError ? error.port : error instanceof Error ? error.name : typeof error);
      throw new ProjectTaskError("task_session_unavailable");
    }
  }
}
