import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely, sql } from "kysely";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatService } from "../../../packages/gateway/src/chat/service.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskCommentRepository } from "../../../packages/gateway/src/project-tasks/comments.js";
import { ProjectTaskRepository } from "../../../packages/gateway/src/project-tasks/repository.js";
import { ProjectTaskService } from "../../../packages/gateway/src/project-tasks/service.js";
import { ProjectTaskSessionRepository } from "../../../packages/gateway/src/project-tasks/sessions.js";
import { createProjectChatHook } from "../../../packages/gateway/src/project-tasks/task-chats.js";
import { ProjectTaskError } from "../../../packages/gateway/src/project-tasks/errors.js";
import { TASK_LIMITS, spreadRanks } from "@matrix-os/contracts/project-tasks";
import { createTaskSessionPorts } from "../../../packages/gateway/src/server/project-task-sessions.js";

const OWNER = { type: "user" as const, id: "user_owner" };
const CHAT_OWNER = { type: "personal" as const, ownerId: OWNER.id };
const CALLER = { ownerScope: OWNER, actor: "user:user_owner" as const };
const PROJECTS: Record<string, { id: string; slug: string }> = {
  proj_demo: { id: "proj_demo", slug: "board-demo" },
  proj_other: { id: "proj_other", slug: "other-work" },
};

/** Every task is a chat: the chat store and the board share one owner database and one transaction. */
describe("task chats over the owner chat store", () => {
  let chatRepository: ChatRepository;
  let tasks: ProjectTaskRepository;
  let service: ProjectTaskService;
  let chats: ReturnType<typeof createTaskSessionPorts>["chats"];
  let projectLookupFails = false;
  const events: Array<{ type: string; taskId: string }> = [];

  const projects = {
    async getProject(slug: string) {
      const project = Object.values(PROJECTS).find((candidate) => candidate.slug === slug);
      return project ? { ok: true as const, project: project as never } : { ok: false as const, status: 404, error: { code: "not_found", message: "" } };
    },
    async getProjectById(_scope: unknown, projectId: string) {
      if (projectLookupFails) return { ok: false as const, status: 503, error: { code: "project_index_unavailable", message: "" } };
      const project = PROJECTS[projectId];
      return project ? { ok: true as const, project: project as never } : { ok: false as const, status: 404, error: { code: "not_found", message: "" } };
    },
  };

  beforeEach(async () => {
    projectLookupFails = false;
    events.length = 0;
    chatRepository = new ChatRepository((await createTestPGlite()).dialect);
    await chatRepository.bootstrap();
    const db = chatRepository.kysely as unknown as Kysely<ProjectTaskDatabase>;
    await bootstrapProjectTaskDatabase(db);
    tasks = new ProjectTaskRepository(db);
    chats = createTaskSessionPorts({
      homePath: "/home/owner", projectManager: {} as never, worktreeManager: {} as never,
      chats: { service: createCanonicalChatService(chatRepository), repository: chatRepository },
      terminalRuntime: {} as never,
    }).chats;
    service = new ProjectTaskService({
      repository: tasks, comments: new ProjectTaskCommentRepository(db), members: async () => [], projects,
      legacyTasks: { listTasks: async () => ({ ok: true as const, tasks: [], nextCursor: null }) },
      publish: async (event) => { events.push({ type: event.type, taskId: event.taskId }); },
      sessions: new ProjectTaskSessionRepository(db), chats,
    });
  });
  afterEach(async () => { await chatRepository.kysely.destroy(); });

  const install = () => chatRepository.setProjectChatHook(createProjectChatHook({
    repository: tasks, projects, moved: (ownerId, chatId, from) => service.noteMoved(ownerId, chatId, from),
  }));
  const createChat = (requestId: string, projectId?: string, title = "Fix the login page") =>
    createCanonicalChatService(chatRepository).create(CHAT_OWNER, { clientRequestId: requestId, title, ...(projectId ? { projectId } : {}) });
  const taskFor = (chatId: string) => tasks.findByChatAny(OWNER.id, chatId);
  const chatRow = (chatId: string) => chatRepository.kysely.selectFrom("chats").selectAll().where("id", "=", chatId).executeTakeFirst();

  const CAPABILITIES = {
    revision: "test", rootChat: true, attachments: [], resources: [], tools: [], approvals: true, userInput: true, resume: true,
    cancellation: true, worktrees: "optional", interactionModes: ["default"], permissionModes: ["default"],
  };
  async function addRun(chatId: string, id: string, status: string, at: string) {
      const ended = ["completed", "failed", "aborted"].includes(status);
      await sql`INSERT INTO chat_messages (id, chat_id, seq, role, state, parts, byte_count, created_at)
        VALUES (${`msg_${id}`}, ${chatId}, ${Number(at.slice(-6, -4))}, 'user', 'committed', '[{"type":"text","text":"Go"}]'::jsonb, 2, ${at})`.execute(chatRepository.kysely);
      await sql`INSERT INTO chat_turns (id, chat_id, client_request_id, base_message_seq, input_message_id, status, created_at, updated_at)
        VALUES (${`cturn_${id}`}, ${chatId}, ${`req_${id}`}, 0, ${`msg_${id}`}, 'accepted', ${at}, ${at})`.execute(chatRepository.kysely);
      await sql`INSERT INTO chat_runs (id, chat_id, turn_id, client_request_id, attempt, driver_kind, instance_id, selection, interaction_mode,
        permission_mode, status, outcome, started_at, completed_at, history_boundary_seq, capability_snapshot, created_at, updated_at)
        VALUES (${`run_${id}`}, ${chatId}, ${`cturn_${id}`}, ${`req_${id}`}, 1, 'codex', 'inst', '{"instanceId":"inst","model":"test"}'::jsonb, 'default', 'default',
        ${status}, ${ended ? status : null}, ${status === "accepted" ? null : at}, ${ended ? at : null}, 0, ${JSON.stringify(CAPABILITIES)}::jsonb, ${at}, ${at})`.execute(chatRepository.kysely);
  }

  it("gives a chat started in a project a task in To do, and none to chats outside a project", async () => {
    install();
    const project = await createChat("req_plain_project", "proj_demo");
    const loose = await createChat("req_plain_loose");
    const unknown = await createChat("req_plain_unknown", "proj_gone");

    expect(await taskFor(project.chat.id)).toMatchObject({
      project_id: "proj_demo", status: "todo", title: "Fix the login page", number: 1, created_by: "system:chat",
    });
    expect(await taskFor(loose.chat.id)).toBeUndefined();
    expect(await taskFor(unknown.chat.id)).toBeUndefined();
  });

  it("creates a board task as an empty chat in Backlog, once per request id", async () => {
    install();
    const body = { title: "Write the release notes", priority: "high" as const, labels: ["docs"], clientRequestId: "req_board_1" };
    const first = await service.createTask(CALLER, "board-demo", body);
    const again = await service.createTask(CALLER, "board-demo", body);

    expect(first.created).toBe(true);
    expect(again).toMatchObject({ created: false, task: { id: first.task.id } });
    expect(first.task).toMatchObject({ status: "backlog", priority: "high", labels: ["docs"], title: "Write the release notes", createdBy: "user:user_owner" });
    expect(await chatRow(first.task.chatId!)).toMatchObject({ title: "Write the release notes", project_id: "proj_demo", message_count: 0, lifecycle: "active" });
    const byChat = await service.listTasks(CALLER, "board-demo", { limit: 1, includeArchived: false, chatId: first.task.chatId! });
    expect(byChat.tasks.map((task) => task.id)).toEqual([first.task.id]);
    const runs = await chatRepository.kysely.selectFrom("chat_runs").select(sql<string>`count(*)`.as("n")).executeTakeFirstOrThrow();
    expect(Number(runs.n)).toBe(0);
  });

  it("keeps the title one value: renaming either side renames both", async () => {
    install();
    const { task } = await service.createTask(CALLER, "board-demo", { title: "Old name", clientRequestId: "req_title" });
    const chat = await chatRow(task.chatId!);
    await chatRepository.rename(CHAT_OWNER, task.chatId!, { title: "Renamed in chat", expectedTitleVersion: Number(chat!.title_version) });
    expect((await taskFor(task.chatId!))?.title).toBe("Renamed in chat");

    const current = await service.getTask(CALLER, "board-demo", task.id);
    const renamed = await service.updateTask(CALLER, "board-demo", task.id, { baseRevision: current.revision, title: "Renamed on board" });
    expect(renamed.title).toBe("Renamed on board");
    expect(await chatRow(task.chatId!)).toMatchObject({ title: "Renamed on board", title_manual: true });

    // A generated title never overwrites a title the person set on the board.
    const after = await chatRow(task.chatId!);
    await chatRepository.updateGeneratedTitle(CHAT_OWNER, task.chatId!, { title: "Generated", expectedTitleVersion: Number(after!.title_version) });
    expect((await taskFor(task.chatId!))?.title).toBe("Renamed on board");
  });

  it("archives and restores both sides together", async () => {
    install();
    const { task } = await service.createTask(CALLER, "board-demo", { title: "Archive me", clientRequestId: "req_archive" });
    const chat = await chatRow(task.chatId!);
    await chatRepository.update(CHAT_OWNER, task.chatId!, { baseRevision: Number(chat!.revision), lifecycle: "archived" });
    expect((await taskFor(task.chatId!))?.archived_at).not.toBeNull();

    await service.setArchived(CALLER, "board-demo", task.id, false);
    expect((await chatRow(task.chatId!))?.lifecycle).toBe("active");
    await service.setArchived(CALLER, "board-demo", task.id, true);
    expect((await chatRow(task.chatId!))?.lifecycle).toBe("archived");
  });

  it("moves a task with its chat between projects, and archives it when the chat leaves projects", async () => {
    install();
    await createChat("req_move_filler", "proj_other");
    const created = await createChat("req_move", "proj_demo");
    let chat = await chatRow(created.chat.id);
    await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: "proj_other" });
    expect(await taskFor(created.chat.id)).toMatchObject({ project_id: "proj_other", number: 2, archived_at: null });

    chat = await chatRow(created.chat.id);
    await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: null });
    const left = await taskFor(created.chat.id);
    expect(left?.project_id).toBe("proj_other");
    expect(left?.archived_at).not.toBeNull();
  });

  // Faults detected: a move left comments on the old board, only the new board heard about
  // it, and deleting a chat after it left its project kept the card.
  it("moves comments with the task, tells the old board, and deletes a detached chat's task", async () => {
    install();
    const created = await createChat("req_move_comments", "proj_demo");
    const task = (await taskFor(created.chat.id))!;
    await service.addComment(CALLER, "board-demo", task.id, "Keep me");
    let chat = await chatRow(created.chat.id);
    await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: "proj_other" });
    events.length = 0;
    await service.chatChanged(OWNER, created.chat.id, "chat.updated");
    expect(events).toEqual([{ type: "task.deleted", taskId: task.id }, { type: "task.updated", taskId: task.id }]);
    const comments = await service.listComments(CALLER, "other-work", task.id, undefined, 50);
    expect(comments.comments.map((comment) => comment.body)).toEqual(["Keep me"]);

    chat = await chatRow(created.chat.id);
    await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: null });
    await chatRepository.hardDelete(CHAT_OWNER, { chatId: created.chat.id, clientRequestId: "req_delete_detached" });
    expect((await taskFor(created.chat.id))?.deleted_at).not.toBeNull();
  });

  // Fault detected: a chat taken out of its project kept its archived task linked, but later
  // renames skipped the hook (both project ids null), so the card kept the old title.
  it("copies a detached chat's new title onto its archived task", async () => {
    install();
    const created = await createChat("req_detached_title", "proj_demo");
    let chat = await chatRow(created.chat.id);
    await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: null });
    chat = await chatRow(created.chat.id);
    await chatRepository.rename(CHAT_OWNER, created.chat.id, { title: "Renamed after leaving", expectedTitleVersion: Number(chat!.title_version) });
    const task = await taskFor(created.chat.id);
    expect(task).toMatchObject({ title: "Renamed after leaving", project_id: "proj_demo" });
    expect(task?.archived_at).not.toBeNull();
    // A chat that never had a task stays without one.
    const plain = await createChat("req_plain_rename");
    chat = await chatRow(plain.chat.id);
    await chatRepository.rename(CHAT_OWNER, plain.chat.id, { title: "Still plain", expectedTitleVersion: Number(chat!.title_version) });
    expect(await taskFor(plain.chat.id)).toBeUndefined();
  });

  // Fault detected: restoring a task whose chat had left its project reported success, but the
  // chat write's hook saw a detached chat and archived the task again in the same transaction.
  it("restores a detached chat's task by bringing the chat back into the task's project", async () => {
    install();
    for (const lifecycle of ["archived", "active"] as const) {
      const created = await createChat(`req_restore_detached_${lifecycle}`, "proj_demo");
      let chat = await chatRow(created.chat.id);
      await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: null, lifecycle });
      const archived = (await taskFor(created.chat.id))!;
      expect(archived.archived_at).not.toBeNull();

      const restored = await service.setArchived(CALLER, "board-demo", archived.id, false);
      expect(restored.archivedAt).toBeNull();
      const saved = await taskFor(created.chat.id);
      expect(saved?.archived_at).toBeNull();
      expect(restored.revision).toBe(Number(saved!.revision));
      chat = await chatRow(created.chat.id);
      expect(chat).toMatchObject({ project_id: "proj_demo", lifecycle: "active" });
    }
  });

  // Fault detected: a chat moved to another project kept its old repository's pull request on the card.
  it("clears the saved pull request when a chat moves its task to another project", async () => {
    install();
    const created = await createChat("req_move_pr", "proj_demo");
    const task = (await taskFor(created.chat.id))!;
    await sql`UPDATE project_tasks SET branch = 'feat/x', pr_number = 7, pr_state = 'open', pr_checks = 'passing',
      pr_review = 'approved', pr_url = 'https://github.com/o/r/pull/7', pr_refreshed_at = now() WHERE id = ${task.id}`.execute(chatRepository.kysely);
    const chat = await chatRow(created.chat.id);
    await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: "proj_other" });
    expect(await taskFor(created.chat.id)).toMatchObject({
      project_id: "proj_other", branch: null, worktree_id: null,
      pr_number: null, pr_state: null, pr_checks: null, pr_review: null, pr_url: null, pr_refreshed_at: null,
    });
    const moved = await service.getTask(CALLER, "other-work", task.id);
    expect(moved.pullRequest ?? null).toBeNull();
  });

  // Fault detected: a chat moved to another project kept its task's terminal links. Those tabs
  // live in the old project's workspace, so the new board showed them as closed while they
  // stayed bound and could not be attached to any other task.
  it("detaches the old project's terminals when a chat moves its task to another project", async () => {
    install();
    const created = await createChat("req_move_terms", "proj_demo");
    const task = (await taskFor(created.chat.id))!;
    const links = new ProjectTaskSessionRepository(tasks.db);
    const ref = "term.ws_demo.tab_one";
    await links.link({ ownerId: OWNER.id, projectId: "proj_demo" }, task.id,
      { ref, kind: "terminal", title: "Old tab" }, "user:user_owner", "session_attached");
    const chat = await chatRow(created.chat.id);
    await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: "proj_other" });
    const other = { ownerId: OWNER.id, projectId: "proj_other" };
    expect(await links.count(other, task.id)).toBe(0);
    expect([...await links.boundRefs(other, [ref])]).toEqual([]);
    const moved = await service.getTask(CALLER, "other-work", task.id);
    expect(moved.sessions).toEqual([]);
  });

  // Fault detected: a chat with no task yet got To do on its first rename, so finished work looked unfinished.
  it("gives an older chat renamed or moved in before its board opens the status of its latest run", async () => {
    // Chats written before the board existed: no hook, so no task.
    const done = await createChat("req_old_done", "proj_demo");
    const live = await createChat("req_old_live", "proj_demo");
    const movedDone = await createChat("req_old_moved");
    const movedEmpty = await createChat("req_old_empty");
    await addRun(done.chat.id, "old_done", "completed", "2026-11-01T10:01:00Z");
    await addRun(live.chat.id, "old_live", "running", "2026-11-01T10:01:00Z");
    await addRun(movedDone.chat.id, "old_moved", "completed", "2026-11-01T10:01:00Z");
    install();
    for (const { chat } of [done, live]) await chatRepository.update(CHAT_OWNER, chat.id, { baseRevision: chat.revision, title: "Renamed" });
    for (const { chat } of [movedDone, movedEmpty]) await chatRepository.update(CHAT_OWNER, chat.id, { baseRevision: chat.revision, projectId: "proj_demo" });

    expect(await taskFor(done.chat.id)).toMatchObject({ title: "Renamed", status: "done" });
    expect(await taskFor(live.chat.id)).toMatchObject({ status: "in_progress" });
    expect(await taskFor(movedDone.chat.id)).toMatchObject({ status: "done" });
    expect(await taskFor(movedEmpty.chat.id)).toMatchObject({ status: "todo" });
    // The board read keeps the finished chat Done.
    await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: false });
    expect(await taskFor(done.chat.id)).toMatchObject({ status: "done" });
  });

  // Fault detected: backfill took the run status from its earlier batch query, so a run that
  // started before the chat lock landed the task in Done while the agent worked.
  it("backfills with the run status read under the chat lock, not the listed one", async () => {
    const created = await createChat("req_backfill_race", "proj_demo", "Started meanwhile");
    await tasks.ensureBoard({ ownerId: OWNER.id, projectId: "proj_demo" }, "BD");
    const [listed] = await tasks.unlinkedChats({ ownerId: OWNER.id, projectId: "proj_demo" }, 10);
    expect(listed).toMatchObject({ id: created.chat.id, runStatus: null });
    await addRun(created.chat.id, "race1", "running", "2026-11-01T00:00:03.000Z");
    const row = await tasks.db.transaction().execute((trx) => tasks.insertBackfilledInside(trx, { ownerId: OWNER.id, projectId: "proj_demo" }, listed!));
    expect(row?.status).toBe("in_progress");
  });

  // Fault detected: moving a chat into a full board moved its active task past the limit
  // that creates and restores enforce.
  it("refuses to move a chat's active task into a full board", async () => {
    install();
    const created = await createChat("req_move_full", "proj_demo");
    await createChat("req_full_seed", "proj_other");
    const at = new Date();
    const filler = spreadRanks(TASK_LIMITS.tasksPerProject - 1).map((rank, index) => ({
      owner_id: OWNER.id, id: `task_fill${index}`, project_id: "proj_other", number: index + 10, title: "Fill", description: "",
      status: "backlog", priority: "none", rank, assignee: null, labels: [], parent_task_id: null,
      due_at: null, worktree_id: null, branch: null, pr_number: null, legacy_session_id: null, comment_count: 0,
      created_by: "user:user_owner", created_at: at, updated_at: at, revision: 1, archived_at: null, deleted_at: null,
    }));
    const db = chatRepository.kysely as unknown as Kysely<ProjectTaskDatabase>;
    for (let index = 0; index < filler.length; index += 500) await db.insertInto("project_tasks").values(filler.slice(index, index + 500) as never).execute();
    const chat = await chatRow(created.chat.id);
    await expect(chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: "proj_other" }))
      .rejects.toMatchObject({ code: "task_limit_reached" });
    expect((await chatRow(created.chat.id))?.project_id).toBe("proj_demo");
    expect((await taskFor(created.chat.id))?.project_id).toBe("proj_demo");
  }, 60_000);

  // Fault detected: chat titles can be longer than the old task limit, and the whole chat create rolled back.
  it("keeps a bounded copy of a long chat title", async () => {
    install();
    const long = "L".repeat(200);
    const created = await createCanonicalChatService(chatRepository).create(CHAT_OWNER, { clientRequestId: "req_long", title: long, projectId: "proj_demo" });
    expect((await taskFor(created.chat.id))?.title).toBe(long);
  });

  // Fault detected: the bulk "archive project chats" path skipped the hook, so chats left
  // the active lists while their cards stayed on the board.
  it("archives tasks with a project's chats archived in bulk", async () => {
    install();
    const first = await createChat("req_bulk_a", "proj_demo");
    const second = await createChat("req_bulk_b", "proj_demo");
    await chatRepository.archiveProjectChats(CHAT_OWNER, "proj_demo");
    expect((await taskFor(first.chat.id))?.archived_at).not.toBeNull();
    expect((await taskFor(second.chat.id))?.archived_at).not.toBeNull();
  });

  // Fault detected: a board create committed its request record apart from the chat and task.
  it("records a board create's request id in the chat transaction", async () => {
    install();
    const body = { title: "Atomic", clientRequestId: "req_atomic" };
    const first = await service.createTask(CALLER, "board-demo", body);
    const op = await chatRepository.kysely.selectFrom("project_task_operations" as never).selectAll()
      .where("client_request_id" as never, "=", "req_atomic" as never).executeTakeFirst() as { task_id: string } | undefined;
    expect(op?.task_id).toBe(first.task.id);
    expect(await service.createTask(CALLER, "board-demo", body)).toMatchObject({ created: false, task: { id: first.task.id } });
    await expect(service.createTask(CALLER, "board-demo", { ...body, title: "Different" })).rejects.toMatchObject({ code: "invalid_request" });
  });

  // Fault detected: a lost after-commit move left a started task in Backlog for good.
  it("moves a started Backlog task to In progress when its board is read", async () => {
    install();
    const { task } = await service.createTask(CALLER, "board-demo", { title: "Ran already", clientRequestId: "req_ran" });
    await addRun(task.chatId!, "r1", "completed", "2026-11-01T00:00:01.000Z");
    const listed = await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: false });
    expect(listed.tasks.find((candidate) => candidate.id === task.id)?.status).toBe("in_progress");
  });

  // Fault detected: the board-read catch-up matched any past run, so a card the person moved
  // back to To do after its chat started jumped to In progress on the next board read.
  it("leaves a started task where the person moved it when the board is read", async () => {
    install();
    const { task } = await service.createTask(CALLER, "board-demo", { title: "Moved back", clientRequestId: "req_moved_back" });
    await addRun(task.chatId!, "mb1", "completed", "2026-11-01T00:00:01.000Z");
    await service.chatChanged(OWNER, task.chatId!, "turn.accepted");
    expect((await service.getTask(CALLER, "board-demo", task.id)).status).toBe("in_progress");
    await service.moveTask(CALLER, "board-demo", task.id, { status: "todo" });

    const listed = await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: false });
    expect(listed.tasks.find((candidate) => candidate.id === task.id)?.status).toBe("todo");
  });

  // Fault detected: the board-read catch-up committed its moves without a change signal,
  // so every other open board kept the card in its old column.
  it("tells open boards about a started task the board read moved", async () => {
    install();
    const { task } = await service.createTask(CALLER, "board-demo", { title: "Recovered start", clientRequestId: "req_recovered" });
    await addRun(task.chatId!, "rs1", "completed", "2026-11-01T00:00:01.000Z");
    events.length = 0;
    await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: false });
    expect(events).toEqual([{ type: "task.updated", taskId: task.id }]);

    events.length = 0;
    await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: false });
    expect(events).toEqual([]);
  });

  // Fault detected: every accepted turn ran the first-turn move, so a later message moved
  // a card the person had put back in To do to In progress again.
  it("leaves a started task where the person moved it when a later turn is accepted", async () => {
    install();
    const { task } = await service.createTask(CALLER, "board-demo", { title: "Later turn", clientRequestId: "req_later_turn" });
    await service.moveTask(CALLER, "board-demo", task.id, { status: "todo" });
    await service.chatChanged(OWNER, task.chatId!, "turn.accepted");
    expect((await service.getTask(CALLER, "board-demo", task.id)).status).toBe("in_progress");

    await service.moveTask(CALLER, "board-demo", task.id, { status: "todo" });
    await service.chatChanged(OWNER, task.chatId!, "turn.accepted");
    expect((await service.getTask(CALLER, "board-demo", task.id)).status).toBe("todo");
  });

  // Fault detected: a chat move locked its source board, then its task, then the destination
  // board, so two chats moved in opposite directions locked the boards in opposite orders.
  it("locks both boards in one stable order before the task when a chat moves projects", async () => {
    install();
    const created = await createChat("req_move_order", "proj_other");
    const order: string[] = [];
    const lockBoard = (tasks as unknown as { lockBoard(trx: unknown, scope: { projectId: string }): Promise<void> }).lockBoard.bind(tasks);
    vi.spyOn(tasks as never, "lockBoard" as never).mockImplementation((async (trx: unknown, scope: { projectId: string }) => {
      order.push(`board:${scope.projectId}`);
      return lockBoard(trx, scope);
    }) as never);
    const findByChat = tasks.findByChat.bind(tasks);
    vi.spyOn(tasks, "findByChat").mockImplementation(async (executor, ownerId, chatId, lock) => {
      if (lock) order.push("task");
      return findByChat(executor, ownerId, chatId, lock);
    });
    const chat = await chatRow(created.chat.id);
    await chatRepository.update(CHAT_OWNER, created.chat.id, { baseRevision: Number(chat!.revision), projectId: "proj_demo" });

    expect(order.slice(0, order.indexOf("task") + 1)).toEqual(["board:proj_demo", "board:proj_other", "task"]);
    expect((await taskFor(created.chat.id))?.project_id).toBe("proj_demo");
  });

  // Fault detected: board edits paired with a chat write locked the chat, then the task, and
  // only then the board (in the chat hook), the reverse of person moves (board, then task).
  it("locks the board before the task in board writes paired with a chat write", async () => {
    install();
    const { task } = await service.createTask(CALLER, "board-demo", { title: "Lock order", clientRequestId: "req_lock_order" });
    const order: string[] = [];
    const lockBoard = (tasks as unknown as { lockBoard(trx: unknown, scope: unknown): Promise<void> }).lockBoard.bind(tasks);
    vi.spyOn(tasks as never, "lockBoard" as never).mockImplementation((async (trx: unknown, scope: unknown) => {
      order.push("board");
      return lockBoard(trx, scope);
    }) as never);
    for (const method of ["updateTaskInside", "setArchivedInside"] as const) {
      const original = (tasks[method] as (...args: unknown[]) => Promise<unknown>).bind(tasks);
      vi.spyOn(tasks, method).mockImplementation((async (...args: unknown[]) => {
        order.push("task");
        return original(...args);
      }) as never);
    }
    const current = await service.getTask(CALLER, "board-demo", task.id);
    await service.updateTask(CALLER, "board-demo", task.id, { baseRevision: current.revision, title: "Lock order renamed" });
    expect(order[0]).toBe("board");
    order.length = 0;
    await service.setArchived(CALLER, "board-demo", task.id, true);
    expect(order[0]).toBe("board");
  });

  // Fault detected: two creates with one request id that both read "no record" before
  // either committed both reported created, and the loser's changed fields were ignored.
  it("checks the committed request record after an overlapping board create", async () => {
    install();
    const body = { title: "Overlap", clientRequestId: "req_overlap" };
    const first = await service.createTask(CALLER, "board-demo", body);
    // The second request read the record before the first committed.
    vi.spyOn(tasks, "findCreate").mockResolvedValueOnce(null);
    await expect(service.createTask(CALLER, "board-demo", { ...body, title: "Changed" })).rejects.toMatchObject({ code: "invalid_request" });
    vi.spyOn(tasks, "findCreate").mockResolvedValueOnce(null);
    expect(await service.createTask(CALLER, "board-demo", body)).toMatchObject({ created: false, task: { id: first.task.id } });
  });

  // Fault detected: a deleted task's backfill still committed a chat with no task.
  it("rolls back a linking chat when its task is gone", async () => {
    install();
    await tasks.ensureBoard({ ownerId: OWNER.id, projectId: "proj_demo" }, "BD");
    const gone = await tasks.createTask({ ownerId: OWNER.id, projectId: "proj_demo" }, {
      id: "task_gone", title: "Gone", clientRequestId: "req_gone", payloadHash: "2".repeat(64),
    }, "system:import");
    await tasks.deleteTask({ ownerId: OWNER.id, projectId: "proj_demo" }, gone.row.id, "system:import");
    await expect(chats.create(OWNER, { clientRequestId: "req_link_gone", title: "Gone", projectId: "proj_demo", ticket: { linkTaskId: gone.row.id } })).rejects.toThrow();
    const row = await chatRepository.kysely.selectFrom("chats").select("id").where("create_request_id", "=", "req_link_gone").executeTakeFirst();
    expect(row).toBeUndefined();
  });

  // Fault detected: a board rename that committed after the backfill read a chatless task's
  // title linked the renamed task to a chat that kept the earlier name, so the two never matched.
  it("gives a linking chat the task's current title, not the one the backfill read", async () => {
    install();
    const scope = { ownerId: OWNER.id, projectId: "proj_demo" };
    await tasks.ensureBoard(scope, "BD");
    const imported = await tasks.createTask(scope, {
      id: "task_renamed", title: "Old name", clientRequestId: "req_renamed", payloadHash: "4".repeat(64),
    }, "system:import");
    // The backfill listed the task as "Old name"; a board rename commits before its chat create.
    await tasks.updateTask(scope, imported.row.id, Number(imported.row.revision), { title: "New name" }, "user:user_owner");
    // An archive that also landed since the read reaches the chat the same way.
    await tasks.setArchived(scope, imported.row.id, true, "user:user_owner");
    const created = await createCanonicalChatService(chatRepository).create(CHAT_OWNER, {
      clientRequestId: "req_link_renamed", title: "Old name", projectId: "proj_demo",
    }, { ticket: { linkTaskId: imported.row.id } });
    const task = await taskFor(created.chat.id);
    expect(task?.title).toBe("New name");
    expect(await chatRow(created.chat.id)).toMatchObject({ title: "New name", lifecycle: "archived" });
    // The create's own answer and its chat.created event carry the linked values, not the request's.
    expect(created.chat).toMatchObject({ title: "New name", lifecycle: "archived" });
    const event = await chatRepository.kysely.selectFrom("chat_outbox").select("payload")
      .where("chat_id", "=", created.chat.id).where("event_type", "=", "chat.created").executeTakeFirstOrThrow();
    const record = (event.payload as { streamContent?: { record?: { chat?: { title?: string; lifecycle?: string } } } }).streamContent?.record?.chat;
    expect(record).toMatchObject({ title: "New name", lifecycle: "archived" });
  });

  // Faults detected: a long imported title stopped every backfill pass, and a full board
  // made every open fail so nothing could be archived to make room.
  it("backfills long imported titles and keeps a full board usable", async () => {
    await tasks.ensureBoard({ ownerId: OWNER.id, projectId: "proj_demo" }, "BD");
    const long = await tasks.createTask({ ownerId: OWNER.id, projectId: "proj_demo" }, {
      id: "task_long", title: "T".repeat(250), clientRequestId: "req_long_import", payloadHash: "3".repeat(64),
    }, "system:import");
    await createChat("req_old_full", "proj_demo", "Waiting for room");
    install();
    const full = vi.spyOn(ProjectTaskRepository.prototype, "insertBackfilledInside").mockRejectedValueOnce(new ProjectTaskError("task_limit_reached"));
    const listed = await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: false });
    expect(listed.tasks.map((task) => task.id)).toContain(long.row.id);
    full.mockRestore();
    const again = await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: false });
    expect(again.tasks.find((task) => task.id === long.row.id)?.chatId).toMatch(/^chat_/);
    expect(again.tasks.some((task) => task.title === "Waiting for room")).toBe(true);
  });

  // Fault detected: deleting a card permanently erased its chat and every message in it, although
  // a task delete is a soft delete and the conversation is the user's record of the work.
  it("deletes a chat's task with the chat, and keeps a deleted task's chat as an ordinary chat", async () => {
    install();
    const viaChat = await createChat("req_delete_chat", "proj_demo");
    await chatRepository.hardDelete(CHAT_OWNER, { chatId: viaChat.chat.id, clientRequestId: "req_delete_chat_1" });
    expect((await taskFor(viaChat.chat.id))?.deleted_at).not.toBeNull();

    const { task } = await service.createTask(CALLER, "board-demo", { title: "Delete from board", clientRequestId: "req_delete_board" });
    await service.deleteTask(CALLER, "board-demo", task.id);
    expect(await chatRow(task.chatId!)).toMatchObject({ title: "Delete from board", project_id: null });
    expect((await taskFor(task.chatId!))?.deleted_at).not.toBeNull();
    const board = await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: true });
    expect(board.tasks.some((listed) => listed.chatId === task.chatId)).toBe(false);

    // Brought back into a project, the kept chat becomes a new task there.
    const chat = await chatRow(task.chatId!);
    await chatRepository.update(CHAT_OWNER, task.chatId!, { baseRevision: Number(chat!.revision), projectId: "proj_demo" });
    const again = await tasks.findByChat(tasks.db, OWNER.id, task.chatId!);
    expect(again).toMatchObject({ project_id: "proj_demo", deleted_at: null });
    expect(again?.id).not.toBe(task.id);
  });

  // Fault detected: a card deleted on an earlier build kept its chat in the project and the
  // chat id on the deleted row, so the backfill's insert hit the unique chat index on every open.
  it("backfills a project chat whose earlier task was deleted while the chat stayed", async () => {
    install();
    const kept = await createChat("req_kept_chat", "proj_demo", "Kept conversation");
    const earlier = (await taskFor(kept.chat.id))!;
    await sql`UPDATE project_tasks SET deleted_at = now() WHERE id = ${earlier.id}`.execute(chatRepository.kysely);
    await sql`UPDATE project_board_settings SET chats_linked_at = NULL`.execute(chatRepository.kysely);

    const { tasks: listed } = await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: true });
    const backfilled = listed.find((listedTask) => listedTask.chatId === kept.chat.id);
    expect(backfilled).toMatchObject({ title: "Kept conversation" });
    expect(backfilled?.id).not.toBe(earlier.id);
    expect((await tasks.getBoard({ ownerId: OWNER.id, projectId: "proj_demo" }))?.chats_linked_at).not.toBeNull();
  });

  it("rolls the chat back when its task cannot be written", async () => {
    install();
    projectLookupFails = true;
    await expect(createChat("req_rollback", "proj_demo")).rejects.toThrow();
    const row = await chatRepository.kysely.selectFrom("chats").select("id").where("create_request_id", "=", "req_rollback").executeTakeFirst();
    expect(row).toBeUndefined();
  });

  it("backfills earlier project chats into Done, or In progress while their agent runs, and gives chatless tasks a chat, once", async () => {
    const old = await createChat("req_old_chat", "proj_demo", "An old conversation");
    const waiting = await createChat("req_old_waiting", "proj_demo", "Waiting on me");
    await addRun(old.chat.id, "o1", "completed", "2026-11-01T00:00:01.000Z");
    await addRun(waiting.chat.id, "w1", "waiting_for_input", "2026-11-01T00:00:02.000Z");
    const archived = await createChat("req_old_archived", "proj_demo", "Archived conversation");
    await chatRepository.update(CHAT_OWNER, archived.chat.id, { baseRevision: archived.chat.revision, lifecycle: "archived" });
    await tasks.ensureBoard({ ownerId: OWNER.id, projectId: "proj_demo" }, "BD");
    const legacy = await tasks.createTask({ ownerId: OWNER.id, projectId: "proj_demo" }, {
      id: "task_legacy", title: "From the old task list", clientRequestId: "req_legacy", payloadHash: "0".repeat(64),
    }, "system:import");
    const archivedLegacy = await tasks.createTask({ ownerId: OWNER.id, projectId: "proj_demo" }, {
      id: "task_legacy_old", title: "Archived import", clientRequestId: "req_legacy_old", payloadHash: "1".repeat(64),
    }, "system:import");
    await tasks.setArchived({ ownerId: OWNER.id, projectId: "proj_demo" }, archivedLegacy.row.id, true, "system:import");
    install();

    const { tasks: listed } = await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: true });
    expect(listed.find((task) => task.chatId === old.chat.id)).toMatchObject({ status: "done", title: "An old conversation", archivedAt: null });
    expect(listed.find((task) => task.chatId === waiting.chat.id)?.status).toBe("in_progress");
    expect(listed.find((task) => task.chatId === archived.chat.id)).toMatchObject({ status: "done" });
    expect(listed.find((task) => task.chatId === archived.chat.id)?.archivedAt).not.toBeNull();
    const linked = listed.find((task) => task.id === legacy.row.id)!;
    expect(linked.chatId).toMatch(/^chat_/);
    expect(await chatRow(linked.chatId!)).toMatchObject({ title: "From the old task list", project_id: "proj_demo", lifecycle: "active" });
    // Fault detected: the archived task's chat was created active and archived in a second transaction.
    const archivedTask = listed.find((task) => task.id === archivedLegacy.row.id)!;
    expect(await chatRow(archivedTask.chatId!)).toMatchObject({ lifecycle: "archived" });
    expect((await tasks.getBoard({ ownerId: OWNER.id, projectId: "proj_demo" }))?.chats_linked_at).not.toBeNull();

    const again = await service.listTasks(CALLER, "board-demo", { limit: 50, includeArchived: true });
    expect(again.tasks).toHaveLength(5);
  });

  it("moves a Backlog task to In progress when its chat's first turn is accepted, and only then", async () => {
    install();
    const { task } = await service.createTask(CALLER, "board-demo", { title: "Start on first message", clientRequestId: "req_first_turn" });
    await service.chatChanged(OWNER, task.chatId!, "turn.accepted");
    expect((await service.getTask(CALLER, "board-demo", task.id)).status).toBe("in_progress");
    expect(events.at(-1)).toEqual({ type: "task.updated", taskId: task.id });

    await service.moveTask(CALLER, "board-demo", task.id, { status: "todo" });
    await service.chatChanged(OWNER, task.chatId!, "chat.updated");
    expect((await service.getTask(CALLER, "board-demo", task.id)).status).toBe("todo");
  });

  it("reads the latest run status of each task's chat", async () => {
    install();
    const first = await createChat("req_status_a", "proj_demo");
    await addRun(first.chat.id, "a1", "completed", "2026-11-01T00:00:01.000Z");
    await addRun(first.chat.id, "a2", "waiting_for_input", "2026-11-01T00:00:02.000Z");
    const task = await taskFor(first.chat.id);
    expect((await service.getTask(CALLER, "board-demo", task!.id)).chatStatus).toBe("blocked");
    expect(await chats.statuses({ type: "user", id: "someone_else" }, [first.chat.id])).toEqual({});
  });
});

describe("task chat wiring beside the chat event stream", () => {
  // Fault detected: the chat outbox held one sink, the event stream registers it first, so
  // the board's registration threw and the gateway crashed at boot.
  it("registers the board on a chat repository whose event stream already holds the sink, and both receive events", async () => {
    const chatRepository = new ChatRepository((await createTestPGlite()).dialect);
    try {
      await chatRepository.bootstrap();
      const db = chatRepository.kysely as unknown as Kysely<ProjectTaskDatabase>;
      await bootstrapProjectTaskDatabase(db);
      const streamed: string[] = [];
      chatRepository.registerOutboxSink(({ event }) => { streamed.push(event.eventType); });
      const published: string[] = [];
      const { registerProjectTaskRoutes } = await import("../../../packages/gateway/src/server/project-task-routes.js");
      const { Hono } = await import("hono");
      expect(() => registerProjectTaskRoutes({
        legacySessions: { getSession: async () => ({ ok: false, status: 404, error: { code: "not_found" } }) },
        app: new Hono(), homePath: "/home/owner", repository: new ProjectTaskRepository(db),
        projectManager: { getProject: async () => ({ ok: true, project: PROJECTS.proj_demo }), getProjectById: async (_scope: unknown, id: string) => (PROJECTS[id] ? { ok: true, project: PROJECTS[id] } : { ok: false, status: 404, error: { code: "not_found", message: "" } }) } as never,
        eventPublisher: { publish: async (event: { type: string }) => { published.push(event.type); } } as never,
        collaboration: null, worktreeManager: {} as never, chatRepository, chatOrchestrator: null, chatExecutionRoots: null,
        terminalRuntime: {} as never,
      })).not.toThrow();

      await createCanonicalChatService(chatRepository).create(CHAT_OWNER, { clientRequestId: "req_wired", title: "Wired", projectId: "proj_demo" });
      expect(streamed).toContain("chat.created");
      await vi.waitFor(() => expect(published).toContain("task.created"));
    } finally {
      await chatRepository.kysely.destroy();
    }
  });
});
