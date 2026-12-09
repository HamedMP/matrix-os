import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi, afterEach } from "vitest";
import { BotToolRequestSchema } from "@matrix-os/contracts";
import { BotBrokerActionError } from "../../../packages/gateway/src/bots/broker-actions.js";
import { createGithubDeveloperService, type GithubDeveloperCommand } from "../../../packages/gateway/src/bots/github-developer-service.js";
import { ensureBotWorkspace } from "../../../packages/gateway/src/bots/instantiation.js";
import { createBotToolDispatcher } from "../../../packages/gateway/src/bots/tool-dispatcher.js";
import { resolveBotWorkspaceRoot } from "../../../packages/gateway/src/chat/bot-workspace-root.js";
import { createRabbitActionGate } from "../../../packages/gateway/src/rabbits/action-gate.js";
import { createManagedPiOwnerTools } from "../../../packages/gateway/src/chat/managed-pi-owner-tools.js";
import { createBotGithubDeveloperTools } from "../../../packages/gateway/src/bots/github-developer-tools.js";
import type { BotRuntimeBinding, ManagedPiRuntimeBinding } from "../../../packages/gateway/src/bots/runtime-registry.js";
import { createBotStateDatabase, insertChat, BOT, OWNER } from "./bot-state-support.js";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotTasksRepository } from "../../../packages/gateway/src/bots/repositories/tasks.js";
import { createBotApprovalsRepository } from "../../../packages/gateway/src/bots/repositories/approvals.js";
import { createBotInteractionsRepository } from "../../../packages/gateway/src/bots/repositories/interactions.js";
import { createBotAccessHandlers } from "../../../packages/gateway/src/bots/access-handlers.js";
import { createBotStateTransactions } from "../../../packages/gateway/src/bots/events.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";

const managed = { kind: "managed_chat", ownerId: OWNER, chatId: "chat_github", runId: "run_github", runtimeHandle: `runtime_${"a".repeat(32)}`,
  executionGeneration: "1", capabilities: ["github.developer"], workspace: { kind: "chat_workspace" }, rootFingerprint: "a".repeat(64), requestClass: "interactive" } as ManagedPiRuntimeBinding;
let serial = 0;
const request = (args: object) => BotToolRequestSchema.parse({ capability: "github.developer", toolCallId: `github_${++serial}`, args }) as Extract<ReturnType<typeof BotToolRequestSchema.parse>, { capability: "github.developer" }>;
const clone = () => request({ action: "clone", path: "repo", repository: "owner/private-test" });
const signal = () => new AbortController().signal;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function service() { return { inspect: vi.fn(async () => ({ account: "owner" })), execute: vi.fn(async () => ({ account: "owner", head: "a".repeat(40) })) }; }

it("managed Chat waits for exact canonical approval before host execution and consumes its receipt once", async () => {
  const events: Array<Record<string, unknown>> = [];
  const ownerTools = createManagedPiOwnerTools({ githubDeveloper: true, authority: async () => ({ permissionMode: "full_access" }), signalFor: () => signal() });
  await ownerTools.open(managed, event => events.push(event));
  const host = service(); const tools = createBotGithubDeveloperTools({ service: host, transact: vi.fn(), authorizeManaged: ownerTools.authorizeGithub });
  const call = clone(); const pending = tools.prepare(managed, "/owned", call, signal());
  await vi.waitFor(() => expect(events[0]?.type).toBe("approval.requested"));
  expect(events[0]?.safeDescription).toContain("owner/private-test"); expect(host.execute).not.toHaveBeenCalled();
  await expect(ownerTools.submit({ owner: { type: "personal", ownerId: "other" }, chatId: managed.chatId, runId: managed.runId,
    approvalId: events[0]!.approvalId as string, decision: "approve", clientRequestId: "req_wrong" })).rejects.toThrow();
  await ownerTools.submit({ owner: { type: "personal", ownerId: OWNER }, chatId: managed.chatId, runId: managed.runId,
    approvalId: events[0]!.approvalId as string, decision: "approve", clientRequestId: "req_approve" });
  await pending;
  const revalidate = vi.fn(async () => undefined);
  await tools.dispatch(managed, "/owned", call, signal(), revalidate);
  expect(revalidate).toHaveBeenCalledOnce(); expect(host.execute).toHaveBeenCalledOnce();
  await expect(tools.dispatch(managed, "/owned", call, signal(), revalidate)).rejects.toMatchObject({ code: "denied" });
  ownerTools.closeRun(managed.runId);
});

it("denies supervised, group, background, ungranted, cancelled and changed-root requests without a host effect", async () => {
  const controller = new AbortController();
  const ownerTools = createManagedPiOwnerTools({ githubDeveloper: true, authority: async () => ({ permissionMode: "supervised" }), signalFor: () => controller.signal });
  await ownerTools.open(managed, () => undefined);
  const host = service(); const tools = createBotGithubDeveloperTools({ service: host, transact: vi.fn(), authorizeManaged: ownerTools.authorizeGithub });
  for (const binding of [managed, { ...managed, group: { scopeId: "shared" } }, { ...managed, requestClass: "background" }, { ...managed, capabilities: [] }] as ManagedPiRuntimeBinding[]) {
    await expect(tools.prepare(binding, "/owned", clone(), signal())).rejects.toThrow();
  }
  controller.abort();
  await expect(tools.prepare(managed, "/owned", request({ action: "status" }), signal())).rejects.toThrow();
  expect(host.execute).not.toHaveBeenCalled(); ownerTools.closeRun(managed.runId);

  const allowed = createBotGithubDeveloperTools({ service: host, transact: vi.fn(), authorizeManaged: async () => undefined });
  const call = request({ action: "status" }); await allowed.prepare(managed, "/owned", call, signal());
  await expect(allowed.dispatch({ ...managed, rootFingerprint: "b".repeat(64) }, "/owned", call, signal(), async () => undefined)).rejects.toMatchObject({ code: "denied" });
  expect(host.execute).not.toHaveBeenCalled();
});

it("recipe Bot persists exact action approval and requires a fresh approval when account or arguments change", async () => {
  const { db, destroy } = await createBotStateDatabase(); cleanup.push(destroy);
  await insertChat(db, managed.chatId);
  await createBotBindingsRepository(db).bindDirect({ ownerId: OWNER, botId: BOT, chatId: managed.chatId, now: new Date().toISOString() });
  const task = await createBotTasksRepository(db).create({ ownerId: OWNER, botId: BOT, chatId: managed.chatId, now: new Date().toISOString() });
  const binding = { ...managed, kind: undefined, botId: BOT, taskId: task.taskId } as unknown as BotRuntimeBinding;
  delete (binding as unknown as Record<string, unknown>).kind;
  const transact = createBotStateTransactions(new ChatRepository(db as never));
  const host = service(); const tools = createBotGithubDeveloperTools({ service: host, transact, authorizeManaged: async () => { throw new Error("Not Chat"); } });
  const first = clone();
  await expect(tools.prepare(binding, "/owned", first, signal())).rejects.toMatchObject({ code: "approval_required" });
  expect(host.execute).not.toHaveBeenCalled();
  const rows = await db.selectFrom("bot_approvals").selectAll().execute(); expect(rows).toHaveLength(1);
  const interaction = await createBotInteractionsRepository(db).get({ ownerId: OWNER, interactionId: rows[0]!.approval_id });
  const handlers = createBotAccessHandlers({ tools: { declaredEffects: async () => [] } });
  await transact(OWNER, tx => handlers.decideApproval(tx, interaction!, "approve"));
  // The ordinary continuation has a new run/tool-call ID, with the same task,
  // exact requested action, owner, root fingerprint and GitHub account.
  const next = { ...binding, runId: "run_github_continued" }; const repeated = clone();
  await tools.prepare(next, "/owned", repeated, signal());
  await tools.dispatch(next, "/owned", repeated, signal(), async () => undefined);
  expect(host.execute).toHaveBeenCalledOnce();
  expect((await createBotApprovalsRepository(db).get({ ownerId: OWNER, approvalId: rows[0]!.approval_id }))?.claimedAt).not.toBeNull();
  host.inspect.mockResolvedValue({ account: "different" });
  await expect(tools.prepare(next, "/owned", clone(), signal())).rejects.toMatchObject({ code: "approval_required" });
  expect(host.execute).toHaveBeenCalledOnce();
});

it("recipe Bot does not ask again for an action the owner's standing rule allows, and still asks for every other action", async () => {
  const { db, destroy } = await createBotStateDatabase(); cleanup.push(destroy);
  await insertChat(db, managed.chatId);
  await createBotBindingsRepository(db).bindDirect({ ownerId: OWNER, botId: BOT, chatId: managed.chatId, now: new Date().toISOString() });
  const task = await createBotTasksRepository(db).create({ ownerId: OWNER, botId: BOT, chatId: managed.chatId, now: new Date().toISOString() });
  const binding = { ...managed, botId: BOT, taskId: task.taskId } as unknown as BotRuntimeBinding;
  delete (binding as unknown as Record<string, unknown>).kind;
  const transact = createBotStateTransactions(new ChatRepository(db as never));
  const standing = vi.fn(async (_binding: unknown, call: { args: { action: string } }) => call.args.action === "push");
  const host = service(); const tools = createBotGithubDeveloperTools({ service: host, transact, standing, authorizeManaged: async () => { throw new Error("Not Chat"); } });
  const push = request({ action: "push", path: "repo", expectedHead: "a".repeat(40) });
  await tools.prepare(binding, "/owned", push, signal());
  await tools.dispatch(binding, "/owned", push, signal(), async () => undefined);
  expect(host.execute).toHaveBeenCalledOnce();
  expect(standing).toHaveBeenCalledWith(binding, push);
  // Nothing was put in front of the owner for the push.
  expect(await db.selectFrom("bot_approvals").selectAll().execute()).toHaveLength(0);
  expect(await db.selectFrom("bot_interactions").selectAll().execute()).toHaveLength(0);
  await expect(tools.prepare(binding, "/owned", clone(), signal())).rejects.toMatchObject({ code: "approval_required" });
  expect(await db.selectFrom("bot_approvals").selectAll().execute()).toHaveLength(1);
  expect(host.execute).toHaveBeenCalledOnce();
});

// The owner's Deny or Pause can be saved after the broker's last check, while the approved action re-reads the
// repository. Real dispatcher, tools, service and Git; only the network commands (push, ls-remote, gh) are recorded.
it.each([
  ["push", "deny", "denied"], ["push", "pause", "not_granted"], ["pull_request", "deny", "denied"],
  // The pull request path reads the remote branch after the re-read; a Deny landing during that read still stops it.
  ["pull_request", "deny_during_remote_read", "denied"],
] as const)("never runs an approved %s when the owner's %s lands while the repository is re-read", async (action, change, code) => {
  const exec = promisify(execFile);
  const { db, destroy } = await createBotStateDatabase(); cleanup.push(destroy);
  const home = await mkdtemp(join(tmpdir(), "github-rabbit-effect-")); cleanup.push(() => rm(home, { recursive: true, force: true }));
  await ensureBotWorkspace(home, BOT);
  const root = await resolveBotWorkspaceRoot({ homePath: home, owner: { type: "personal", ownerId: OWNER }, ref: { kind: "bot_workspace", botId: BOT } });
  const repo = join(root.primaryWorkspaceRoot, "repo"); await mkdir(repo);
  await exec("git", ["init", "-b", "main"], { cwd: repo });
  await exec("git", ["config", "remote.origin.url", "git@github.com:owner/private-test.git"], { cwd: repo });
  await writeFile(join(repo, "first.txt"), "first\n");
  await exec("git", ["add", "first.txt"], { cwd: repo });
  await exec("git", ["-c", "user.name=Seed", "-c", "user.email=seed@example.com", "commit", "-m", "seed"], { cwd: repo });
  await exec("git", ["switch", "-c", "matrix/guard"], { cwd: repo });
  const head = (await exec("git", ["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();

  await insertChat(db, managed.chatId);
  await createBotBindingsRepository(db).bindDirect({ ownerId: OWNER, botId: BOT, chatId: managed.chatId, now: new Date().toISOString() });
  const task = await createBotTasksRepository(db).create({ ownerId: OWNER, botId: BOT, chatId: managed.chatId, now: new Date().toISOString() });
  const binding = { ...managed, botId: BOT, taskId: task.taskId, rootFingerprint: root.fingerprint } as unknown as BotRuntimeBinding;
  delete (binding as unknown as Record<string, unknown>).kind;

  const state = { rule: "allow" as "allow" | "deny", paused: false };
  const gate = createRabbitActionGate({ decide: async () => ({ rule: state.rule, profiled: true }) },
    { enabled: async () => true, paused: async () => state.paused });
  let dispatching = false, snapshots = 0;
  let entered!: () => void, release!: () => void;
  const reread = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  const effects: string[] = [];
  const run: GithubDeveloperCommand = async (command, args, options) => {
    if (command === "gh") {
      if (args[1] === "create") effects.push("pull request");
      return { stdout: args[1] === "create" ? "" : "[]", stderr: "" };
    }
    if (args.includes("push")) { effects.push("push"); return { stdout: "", stderr: "" }; }
    if (args.includes("ls-remote")) {
      if (dispatching && change === "deny_during_remote_read") state.rule = "deny";
      return { stdout: `${head}\trefs/heads/matrix/guard\n`, stderr: "" };
    }
    const result = await exec(command, args, options);
    // The branch name is the last read of a repository snapshot. In a dispatch the first snapshot checks the approved
    // plan and the second is the re-read just before the effect: hold the real service once that one is complete.
    if (dispatching && args.includes("--show-current") && ++snapshots === 2) { entered(); await held; }
    return result;
  };
  const service = createGithubDeveloperService({ homePath: home, status: async () => ({ ready: true, user: "owner" }), run });
  cleanup.push(() => service.close());
  const transact = createBotStateTransactions(new ChatRepository(db as never));
  const github = createBotGithubDeveloperTools({ service, transact, authorizeManaged: async () => { throw new Error("Not Chat"); },
    assertEffect: (bound, call) => gate.assertEffect(bound, call) });
  const dispatcher = createBotToolDispatcher({ homePath: home, githubDeveloper: github });
  const args = action === "push" ? { action, path: "repo", expectedHead: head }
    : { action, path: "repo", expectedHead: head, base: "main", title: "Demo", body: "Proof" };

  await expect(dispatcher.prepare!(binding, request(args), signal())).rejects.toMatchObject({ code: "approval_required" });
  const [approval] = await db.selectFrom("bot_approvals").selectAll().execute();
  const interaction = await createBotInteractionsRepository(db).get({ ownerId: OWNER, interactionId: approval!.approval_id });
  await transact(OWNER, tx => createBotAccessHandlers({ tools: { declaredEffects: async () => [] } }).decideApproval(tx, interaction!, "approve"));
  const next = { ...binding, runId: "run_github_continued" }; const approved = request(args);
  await dispatcher.prepare!(next, approved, signal());
  expect((await createBotApprovalsRepository(db).get({ ownerId: OWNER, approvalId: approval!.approval_id }))?.claimedAt).not.toBeNull();

  dispatching = true;
  const pending = dispatcher.dispatch(next, approved, signal());
  await reread;
  try {
    expect(effects).toEqual([]);
    if (change === "pause") state.paused = true; else if (change === "deny") state.rule = "deny";
  } finally { release(); }
  await expect(pending).rejects.toEqual(new BotBrokerActionError(code));
  expect(effects).toEqual([]);
}, 30_000);

it("runs an approved push when nothing changed, with the rabbit guard read after the repository re-read", async () => {
  const order: string[] = [];
  const host = { inspect: vi.fn(async () => ({ account: "owner" })),
    execute: vi.fn(async (_root: string, _args: unknown, _signal: AbortSignal, guard?: { assertCurrent(): Promise<void> }) => {
      order.push("reread"); await guard!.assertCurrent(); order.push("push"); return { pushed: true };
    }) };
  const tools = createBotGithubDeveloperTools({ service: host as never, transact: vi.fn(), authorizeManaged: async () => undefined,
    assertEffect: async (_bound, call) => { order.push(`guard:${call.args.action}`); } });
  const call = request({ action: "push", path: "repo", expectedHead: "a".repeat(40) });
  await tools.prepare(managed, "/owned", call, signal());
  await tools.dispatch(managed, "/owned", call, signal(), async () => { order.push("current"); });
  expect(order).toEqual(["current", "reread", "current", "guard:push", "push"]);
});
