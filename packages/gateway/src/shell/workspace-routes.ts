import type { ResolveFolderProject } from "../project-folder-metadata.js";
import type { NativeTabAdmission, NativeTabCompletion, NativeTabReservation } from "@matrix-os/terminal-runtime/native-host-lifecycle";
import { terminalNativeOrdinaryCommand, TerminalManagedLaunchSchema } from "../terminal/native-launch.js";
import type { TerminalWindowLayoutStore } from "./terminal-window-layout-store.js";
import type { CanonicalTerminalLaunch } from "../terminal/canonical-launch.js";
import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import {
  CanonicalChatIdSchema,
  ProjectIdSchema,
  ProjectFolderTargetPathSchema,
  ProviderIdSchema,
  SafeDisplayStringSchema,
  TerminalEndedTabRestartSchema,
  TerminalPaneActionSchema,
  TerminalRefSchema,
  TerminalTabIdSchema,
  TerminalTabUiStatePatchSchema,
  TerminalWorkspaceIdSchema,
  ThreadIdSchema,
  type TerminalTab,
  type TerminalEndedTabRestart,
  type TerminalRef,
  type TerminalPaneAction,
  type TerminalWorkspace,
} from "@matrix-os/contracts";
import type { Context } from "hono";
import { TerminalRateLimitedError, TerminalRuntimeError } from "@matrix-os/terminal-runtime";
import { isHerdrTerminalRef } from "@matrix-os/contracts/herdr-terminals";
import type { RequestPrincipal } from "../request-principal.js";
import { getVerifiedAgentTerminal } from "../terminal-agent/tab-credential.js";
import { hasVerifiedLocalTerminal } from "../terminal-agent/local-token.js";
import type { RuntimeIdentitySource } from "../chat/expected-target.js";
import {
  ProjectFenceError,
  type LegacyProjectOperationAdmission,
} from "../collaboration/project-fence.js";
import { z } from "zod/v4";
import { currentTerminalFolder, type TerminalAgentStatusSource } from "../terminal-agent/status-source.js";
import { toShellError } from "./errors.js";
import { terminalExpectedTargetGuard } from "./terminal-expected-target.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { SHELL_SESSION_CREATE_RATE_LIMIT } from "./routes.js";
import {
  saveTerminalPasteAsset,
  TERMINAL_PASTE_ASSET_BODY_LIMIT,
} from "./paste-assets.js";

const TERMINAL_PASTE_ASSET_BASE64_LIMIT = Math.ceil(TERMINAL_PASTE_ASSET_BODY_LIMIT / 3) * 4;
const TERMINAL_PASTE_ASSET_JSON_LIMIT = TERMINAL_PASTE_ASSET_BASE64_LIMIT + 1024;

const EnsureWorkspaceSchema = z.strictObject({
  projectId: ProjectIdSchema.optional(),
  folderPath: ProjectFolderTargetPathSchema.optional(),
}).refine(input => input.projectId === undefined || input.folderPath === undefined);
const CreateTabSchema = z.object({
  tabId: TerminalTabIdSchema.optional(),
  name: SafeDisplayStringSchema,
  cwd: z.string().max(4096),
  command: z.array(z.string().min(1).max(4096)).min(1).max(128).optional(),
  agent: z.object({
    providerId: ProviderIdSchema,
    threadId: ThreadIdSchema.optional(),
  }).strict().optional(),
  chatId: CanonicalChatIdSchema.optional(),
  managedLaunch: TerminalManagedLaunchSchema.optional(),
}).strict().refine(input => !input.managedLaunch || (!input.command && !input.agent && !input.chatId));
const RenameTabSchema = z.object({
  name: SafeDisplayStringSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();
const ReorderTabsSchema = z.object({
  tabIds: z.array(TerminalTabIdSchema).max(10_000),
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();
const DeleteWorkspaceSchema = z.object({ confirmTerminate: z.boolean() }).strict();
const PaneActionQuerySchema = z.object({ chatId: CanonicalChatIdSchema.optional() }).strict();
const PasteAssetsSchema = z.object({
  kind: z.enum(["image", "file"]).default("image"),
  assets: z.array(z.object({
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(120),
    dataBase64: z.string().max(TERMINAL_PASTE_ASSET_BASE64_LIMIT),
  }).strict()).length(1),
}).strict();

export interface TerminalWorkspaceRouteRuntime {
  restartEndedTab?(ref: TerminalRef, input: TerminalEndedTabRestart): Promise<TerminalTab>;
  prepareNativeTab?(workspaceId: string, input: NativeTabAdmission): Promise<NativeTabReservation>;
  completeNativeTab?(ref: TerminalRef, input: NativeTabCompletion): Promise<TerminalTab>;
  listWorkspaces(options?: { includeHerdr?: boolean }): Promise<TerminalWorkspace[]>;
  ensureWorkspace(input?: { projectId?: string }): Promise<TerminalWorkspace>;
  createTab(workspaceId: string, input: {
    tabId?: string;
    name: string;
    cwd: string;
    accessScope?: TerminalTab["accessScope"];
    nativeHost?: import("@matrix-os/contracts").TerminalNativeHostRef;
    command?: string[];
    agent?: TerminalTab["agent"];
  }): Promise<TerminalTab>;
  renameTab?(ref: { workspaceId: string; tabId: string }, input: { name: string; baseRevision: number }): Promise<TerminalTab>;
  reorderTabs?(workspaceId: string, input: { tabIds: string[]; baseRevision: number }): Promise<TerminalWorkspace>;
  terminateTab?(ref: { workspaceId: string; tabId: string }): Promise<void>;
  deleteTab?(ref: { workspaceId: string; tabId: string }, expectedIncarnation?: string): Promise<void>;
  paneAction?(ref: { workspaceId: string; tabId: string }, action: TerminalPaneAction): Promise<void>;
  updateTabUiState?(ref: { workspaceId: string; tabId: string }, input: z.infer<typeof TerminalTabUiStatePatchSchema>): Promise<TerminalTab>;
  deletionImpact(workspaceId: string): Promise<{ runningTabs: number; tabs: TerminalTab[] }>;
  deleteWorkspace(workspaceId: string, input: { confirmTerminate: boolean }): Promise<void>;
}

export type TerminalRuntimeOwnerAccess = "allowed" | "not_found" | "unavailable";
export type TerminalRuntimeRefAccess = TerminalRuntimeOwnerAccess | "chat_required" | "repository_required";

export interface TerminalWorkspaceProjectAdmission {
  withProject<T>(
    ownerId: string,
    projectId: string | undefined,
    kind: "write" | "run",
    operation: () => Promise<T>,
  ): Promise<T>;
  withWorkspace<T>(
    ownerId: string,
    workspaceId: string,
    kind: "write" | "run",
    operation: () => Promise<T>,
  ): Promise<T>;
}

export function createTerminalWorkspaceProjectAdmission(options: {
  runtime: Pick<TerminalWorkspaceRouteRuntime, "listWorkspaces">;
  projectOperationAdmission?: LegacyProjectOperationAdmission;
  /** The terminal owner: an adopted Herdr space (scope `herdr`) admits only them. */
  terminalOwnerIds?: readonly string[];
}): TerminalWorkspaceProjectAdmission {
  async function withProject<T>(
    ownerId: string,
    projectId: string | undefined,
    kind: "write" | "run",
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!projectId || !options.projectOperationAdmission) return operation();
    return options.projectOperationAdmission.withLegacyAdmission({
      ownerType: "personal",
      ownerId,
      projectId,
      kind,
    }, operation);
  }

  return {
    withProject,
    async withWorkspace<T>(
      ownerId: string,
      workspaceId: string,
      kind: "write" | "run",
      operation: () => Promise<T>,
    ): Promise<T> {
      // Without project admission the route's own owner gate and the ref check (which keeps
      // adopted Herdr spaces owner-only) are the whole admission.
      if (!options.projectOperationAdmission) return operation();
      // Herdr terminals (spec 2701) belong to no Matrix project; the owner gate still applies.
      if (isHerdrTerminalRef({ workspaceId })) return operation();
      // Adopted Herdr spaces (spec 2772 herdr-import) are ordinary refs here, so look them up too.
      const workspace = (await options.runtime.listWorkspaces({ includeHerdr: true }))
        .find((candidate) => candidate.id === workspaceId);
      if (!workspace) throw new TerminalRuntimeError("not_found");
      // They belong to no project: admission is the owner, explicitly.
      if (workspace.scope === "herdr") {
        if (options.terminalOwnerIds && !options.terminalOwnerIds.includes(ownerId)) throw new TerminalRuntimeError("not_found");
        return operation();
      }
      const projectId = workspace.scope === "project" ? workspace.projectId : undefined;
      return withProject(ownerId, projectId, kind, operation);
    },
  };
}

/** Canonical terminal ownership only; authentication and Chat scopes keep the actor. */
export function terminalResourceOwnerId(principal: RequestPrincipal, previewOwnerId?: string): string {
  return previewOwnerId ?? principal.userId;
}

export function terminalRuntimeOwnerAccess(
  principal: RequestPrincipal,
  terminalOwnerIds: readonly string[],
  previewOwnerId?: string,
): TerminalRuntimeOwnerAccess {
  const configuredOwners = terminalOwnerIds
    .map((ownerId) => ownerId.trim())
    .filter((ownerId, index, ownerIds) => Boolean(ownerId) && ownerIds.indexOf(ownerId) === index);
  if (configuredOwners.length !== 1) return "unavailable";
  if (configuredOwners[0] === principal.userId) return "allowed";
  return previewOwnerId === configuredOwners[0] ? "allowed" : "not_found";
}

export async function terminalRuntimeRefAccess(
  principal: RequestPrincipal,
  terminalOwnerIds: readonly string[],
  runtime: Pick<TerminalWorkspaceRouteRuntime, "listWorkspaces">,
  refInput: TerminalRef,
  previewOwnerId?: string,
): Promise<TerminalRuntimeRefAccess> {
  const ownerAccess = terminalRuntimeOwnerAccess(principal, terminalOwnerIds, previewOwnerId);
  if (ownerAccess !== "allowed") return ownerAccess;
  const ref = TerminalRefSchema.parse(refInput);
  const workspace = (await runtime.listWorkspaces({ includeHerdr: true }))
    .find((candidate) => candidate.id === ref.workspaceId);
  // An adopted Herdr space is the owner's own (spec 2772 herdr-import): never through preview delegation.
  if (workspace?.scope === "herdr" && terminalRuntimeOwnerAccess(principal, terminalOwnerIds) !== "allowed") return "not_found";
  const tab = workspace?.tabs.find((candidate) => candidate.id === ref.tabId);
  if (!tab) return "not_found";
  if (tab.accessScope === "owner") return "allowed";
  if (tab.accessScope === "chat") return "chat_required";
  return "repository_required";
}

export function createTerminalWorkspaceRoutes(options: {
  runtime: TerminalWorkspaceRouteRuntime;
  homePath?: string;
  layoutStore?: Pick<TerminalWindowLayoutStore, "deleteCanonicalTab">;
  managedLaunch?: Pick<CanonicalTerminalLaunch, "launch" | "fence" | "fenceWorkspace" | "available">;
  getPrincipal: (context: Context) => RequestPrincipal;
  getPreviewTerminalOwner?: (context: Context) => string | undefined;
  resolveFolderProject?: ResolveFolderProject;
  terminalOwnerIds: readonly string[];
  status?: Pick<TerminalAgentStatusSource, "agentFacts">;
  projectOperationAdmission?: LegacyProjectOperationAdmission;
  /** The owner's Herdr terminals (spec 2701): whether a ref is one listed now. Absent when Herdr sessions are off. */
  herdrTerminals?: { listed(ref: TerminalRef): Promise<boolean> };
  /** Tab creation is rate-limited, not count-capped (spec 2772 E4). */
  tabCreateRateLimiter?: RateLimiter;
  runtimeIdentity?: RuntimeIdentitySource;
  chatTerminals?: {
    prepare(principal: RequestPrincipal, chatId: string): Promise<{ runId?: string; cwd?: string }>;
    bind(principal: RequestPrincipal, input: {
      chatId: string;
      runId?: string;
      sessionId: string;
      sessionCreatedAt: string;
    }): Promise<void>;
    authorizePaneAction?(principal: RequestPrincipal, input: {
      chatId: string;
      sessionId: string;
      sessionCreatedAt: string;
    }): Promise<boolean>;
    listBoundSessionIds?(principal: RequestPrincipal, sessionIds: readonly string[]): Promise<readonly string[]>;
  };
}): Hono {
  const projectAdmission = createTerminalWorkspaceProjectAdmission(options);
  const terminateTabForChat = options.chatTerminals
    ? options.runtime.terminateTab?.bind(options.runtime)
    : undefined;
  if (options.chatTerminals && !terminateTabForChat) {
    throw new Error("Chat terminal cleanup is unavailable");
  }
  const app = new Hono();
  const mutationLimit = bodyLimit({ maxSize: 16 * 1024 });
  const expectedTarget = terminalExpectedTargetGuard(options.getPrincipal, options.runtimeIdentity);
  const tabCreateLimiter = options.tabCreateRateLimiter ?? createRateLimiter(SHELL_SESSION_CREATE_RATE_LIMIT);
  const deleteLimit = bodyLimit({ maxSize: 1024 });
  const pasteLimit = bodyLimit({ maxSize: TERMINAL_PASTE_ASSET_JSON_LIMIT });
  const getResourceOwnerId = (c: Context, principal: RequestPrincipal) => (
    terminalResourceOwnerId(principal, options.getPreviewTerminalOwner?.(c))
  );

  app.use("*", async (c, next) => {
    const principal = options.getPrincipal(c);
    const access = terminalRuntimeOwnerAccess(
      principal,
      options.terminalOwnerIds,
      options.getPreviewTerminalOwner?.(c),
    );
    if (access === "unavailable") return c.json({ error: "Terminal operation unavailable" }, 503);
    if (access === "not_found") return c.json({ error: "Terminal operation failed" }, 404);
    await next();
  });

  app.get("/workspaces", async (c) => {
    // Adopted Herdr spaces only for the owner itself and only when asked (`scopes=herdr`).
    const owner = terminalRuntimeOwnerAccess(options.getPrincipal(c), options.terminalOwnerIds) === "allowed";
    const includeHerdr = owner && (c.req.query("scopes") ?? "").split(",").includes("herdr");
    try {
      const [workspaces, facts] = await Promise.all([
        options.runtime.listWorkspaces({ includeHerdr }),
        owner && c.req.query("cwd") === "live" ? options.status?.agentFacts?.() : undefined,
      ]);
      if (!facts) return c.json({ workspaces });
      return c.json({
        workspaces: workspaces.map((workspace) => ({
          ...workspace,
          tabs: workspace.tabs.map((tab) => tab.accessScope === "owner" ? {
            ...tab,
            currentFolder: currentTerminalFolder(facts, { workspaceId: workspace.id, tabId: tab.id }, tab) ?? null,
          } : tab),
        })),
      });
    }
    catch (error) { return runtimeFailure(c, error); }
  });

  app.post("/workspaces/ensure", mutationLimit, expectedTarget, async (c) => {
    try {
      const body = EnsureWorkspaceSchema.parse(await c.req.json());
      const principal = options.getPrincipal(c);
      let projectId = body.projectId;
      if (body.folderPath !== undefined) {
        if (terminalRuntimeOwnerAccess(principal, options.terminalOwnerIds) !== "allowed") {
          return c.json({ error: "Terminal operation failed" }, 404);
        }
        if (!options.resolveFolderProject) return c.json({ error: "Terminal operation unavailable" }, 503);
        const folder = await options.resolveFolderProject({ path: body.folderPath, ownerScope: { type: "user", id: principal.userId } });
        if (!folder.ok) return c.json({ error: folder.error }, folder.status);
        projectId = ProjectIdSchema.parse(folder.project.id);
      }
      return await projectAdmission.withProject(getResourceOwnerId(c, principal), projectId, "run", async () => (
        c.json({ workspace: await options.runtime.ensureWorkspace(projectId === undefined ? {} : { projectId }) })
      ));
    } catch (error) { return requestFailure(c, error); }
  });

  app.post("/workspaces/:workspaceId/tabs", mutationLimit, expectedTarget, async (c) => {
    try {
      const workspaceId = TerminalWorkspaceIdSchema.parse(c.req.param("workspaceId"));
      const body = CreateTabSchema.parse(await c.req.json());
      const principal = options.getPrincipal(c);
      if (!tabCreateLimiter.check(getResourceOwnerId(c, principal))) {
        return c.json(
          { error: { code: "rate_limited", message: "Too many terminals opened at once" } },
          429,
          { "Retry-After": String(Math.ceil(SHELL_SESSION_CREATE_RATE_LIMIT.lockoutMs / 1000)) },
        );
      }
      if (body.chatId && (!principal || !options.chatTerminals)) {
        throw new Error("Chat terminal dependencies are unavailable");
      }
      const binding = body.chatId && principal && options.chatTerminals
        ? await options.chatTerminals.prepare(principal, body.chatId)
        : null;
      return await projectAdmission.withWorkspace(getResourceOwnerId(c, principal), workspaceId, "run", async () => {
        if (body.managedLaunch) {
          if (!options.managedLaunch || options.getPreviewTerminalOwner?.(c)) return c.json({ tab: await options.runtime.createTab(workspaceId, {
            tabId: body.tabId, name: body.name, cwd: body.cwd, accessScope: "owner", agent: { providerId: body.managedLaunch.harness },
            command: terminalNativeOrdinaryCommand(body.managedLaunch),
          }) }, 201);
          return c.json({ tab: await options.managedLaunch.launch(principal, workspaceId, { ...body, managedLaunch: body.managedLaunch }) }, 201);
        }
        const tab = await options.runtime.createTab(workspaceId, {
          ...(body.tabId ? { tabId: body.tabId } : {}),
          name: body.name,
          cwd: binding?.cwd ?? body.cwd,
          accessScope: body.chatId ? "chat" : "owner",
          ...(body.command ? { command: body.command } : {}),
          ...(body.agent ? { agent: body.agent } : {}),
        });
        if (body.chatId && binding && options.chatTerminals && terminateTabForChat) {
          try {
            await options.chatTerminals.bind(principal, {
              chatId: body.chatId,
              ...(binding.runId ? { runId: binding.runId } : {}),
              sessionId: `${workspaceId}:${tab.id}`,
              sessionCreatedAt: tab.createdAt,
            });
          } catch (error: unknown) {
            try { await terminateTabForChat({ workspaceId, tabId: tab.id }); }
            catch (cleanupError: unknown) { console.error("[gateway] Chat terminal cleanup failed", cleanupError); }
            throw error;
          }
        }
        return c.json({ tab }, 201);
      });
    } catch (error) { return requestFailure(c, error); }
  });

  app.post("/workspaces/:workspaceId/tabs/:tabId/restart", mutationLimit, async (c) => {
    try {
      const principal = options.getPrincipal(c);
      if (hasVerifiedLocalTerminal(c) || getVerifiedAgentTerminal(c)
        || terminalRuntimeOwnerAccess(principal, options.terminalOwnerIds) !== "allowed") {
        return c.json({ error: "Terminal operation failed" }, 404);
      }
      if (!options.runtime.restartEndedTab) return c.json({ error: "Terminal operation unavailable" }, 503);
      const ref = terminalRefFromParams(c.req.param("workspaceId"), c.req.param("tabId"));
      const input = TerminalEndedTabRestartSchema.parse(await c.req.json());
      if (!tabCreateLimiter.check(principal.userId)) throw new TerminalRateLimitedError(SHELL_SESSION_CREATE_RATE_LIMIT.lockoutMs);
      const tab = await projectAdmission.withWorkspace(principal.userId, ref.workspaceId, "run",
        () => options.runtime.restartEndedTab!(ref, input));
      if (tab.status !== "running") return c.json({ error: "Terminal operation unavailable" }, 503);
      return c.json({ tab }, 201);
    } catch (error) { return requestFailure(c, error); }
  });

  app.patch("/workspaces/:workspaceId/tabs/:tabId", mutationLimit, async (c) => {
    try {
      if (!options.runtime.renameTab) return c.json({ error: "Terminal operation unavailable" }, 503);
      const ref = terminalRefFromParams(c.req.param("workspaceId"), c.req.param("tabId"));
      const input = RenameTabSchema.parse(await c.req.json());
      const principal = options.getPrincipal(c);
      return await projectAdmission.withWorkspace(getResourceOwnerId(c, principal), ref.workspaceId, "write", async () => (
        c.json({ tab: await options.runtime.renameTab!(ref, input) })
      ));
    } catch (error) { return requestFailure(c, error); }
  });

  app.put("/workspaces/:workspaceId/tabs/order", mutationLimit, async (c) => {
    try {
      if (!options.runtime.reorderTabs) return c.json({ error: "Terminal operation unavailable" }, 503);
      const workspaceId = TerminalWorkspaceIdSchema.parse(c.req.param("workspaceId"));
      const input = ReorderTabsSchema.parse(await c.req.json());
      const principal = options.getPrincipal(c);
      return await projectAdmission.withWorkspace(getResourceOwnerId(c, principal), workspaceId, "write", async () => (
        c.json({ workspace: await options.runtime.reorderTabs!(workspaceId, input) })
      ));
    } catch (error) { return requestFailure(c, error); }
  });

  app.delete("/workspaces/:workspaceId/tabs/:tabId", deleteLimit, async (c) => {
    try {
      const deleteTab = options.runtime.deleteTab?.bind(options.runtime);
      if (!deleteTab) return c.json({ error: "Terminal operation unavailable" }, 503);
      const ref = terminalRefFromParams(c.req.param("workspaceId"), c.req.param("tabId"));
      const principal = options.getPrincipal(c);
      return await projectAdmission.withWorkspace(getResourceOwnerId(c, principal), ref.workspaceId, "run", async () => {
        options.managedLaunch?.fence(ref);
        if (options.layoutStore) await options.layoutStore.deleteCanonicalTab(ref, () => deleteTab(ref));
        else await deleteTab(ref);
        return c.body(null, 204);
      });
    } catch (error) { return requestFailure(c, error); }
  });

  // A distinct path keeps old gateways from accepting an unfenced delete.
  app.delete("/workspaces/:workspaceId/tabs/:tabId/end", deleteLimit, async (c, next) => {
    if (terminalRuntimeOwnerAccess(options.getPrincipal(c), options.terminalOwnerIds) !== "allowed") {
      return c.json({ error: "Terminal operation failed" }, 404);
    }
    return next();
  }, terminalExpectedTargetGuard(options.getPrincipal, options.runtimeIdentity, { required: true }), async (c) => {
    try {
      const deleteTab = options.runtime.deleteTab?.bind(options.runtime);
      if (!deleteTab) return c.json({ error: "Terminal operation unavailable" }, 503);
      const ref = terminalRefFromParams(c.req.param("workspaceId"), c.req.param("tabId"));
      const [incarnation] = z.tuple([z.string().regex(/^ti_[a-f0-9]{32}$/)]).parse(c.req.queries("expectedIncarnation"));
      const principal = options.getPrincipal(c);
      return await projectAdmission.withWorkspace(principal.userId, ref.workspaceId, "run", async () => {
        const end = async () => {
          await deleteTab(ref, incarnation);
          options.managedLaunch?.fence(ref, incarnation);
        };
        if (options.layoutStore) await options.layoutStore.deleteCanonicalTab(ref, end, { requireCurrent: true });
        else await end();
        return c.body(null, 204);
      });
    } catch (error) { return requestFailure(c, error); }
  });

  app.post("/workspaces/:workspaceId/tabs/:tabId/pane-actions", mutationLimit, async (c) => {
    try {
      if (!options.runtime.paneAction) return c.json({ error: "Terminal operation unavailable" }, 503);
      const ref = terminalRefFromParams(c.req.param("workspaceId"), c.req.param("tabId"));
      const query = PaneActionQuerySchema.parse(Object.fromEntries(new URL(c.req.url).searchParams.entries()));
      const action = TerminalPaneActionSchema.parse(await c.req.json());
      const principal = options.getPrincipal(c);
      const sessionId = `${ref.workspaceId}:${ref.tabId}`;
      if (query.chatId !== undefined) {
        if (!options.chatTerminals?.authorizePaneAction) {
          return c.json({ error: "Terminal operation unavailable" }, 503);
        }
        const workspace = (await options.runtime.listWorkspaces()).find((candidate) => candidate.id === ref.workspaceId);
        const tab = workspace?.tabs.find((candidate) => candidate.id === ref.tabId);
        if (!tab || !await options.chatTerminals.authorizePaneAction(principal, {
          chatId: query.chatId,
          sessionId,
          sessionCreatedAt: tab.createdAt,
        })) {
          return c.json({ error: "Terminal operation failed" }, 404);
        }
      } else if (options.chatTerminals) {
        if (!options.chatTerminals.listBoundSessionIds) {
          return c.json({ error: "Terminal operation unavailable" }, 503);
        }
        const bound = await options.chatTerminals.listBoundSessionIds(principal, [sessionId]);
        if (bound.includes(sessionId)) return c.json({ error: "Terminal operation failed" }, 404);
      }
      return await projectAdmission.withWorkspace(getResourceOwnerId(c, principal), ref.workspaceId, "run", async () => {
        if (action.type === "close") options.managedLaunch?.fence(ref);
        await options.runtime.paneAction!(ref, action);
        return c.json({ ok: true });
      });
    } catch (error) { return requestFailure(c, error); }
  });

  app.patch("/workspaces/:workspaceId/tabs/:tabId/ui-state", mutationLimit, async (c) => {
    try {
      if (!options.runtime.updateTabUiState) return c.json({ error: "Terminal operation unavailable" }, 503);
      const ref = terminalRefFromParams(c.req.param("workspaceId"), c.req.param("tabId"));
      const input = TerminalTabUiStatePatchSchema.parse(await c.req.json());
      const principal = options.getPrincipal(c);
      if (input.themeOverrideId !== undefined && terminalRuntimeOwnerAccess(principal, options.terminalOwnerIds) !== "allowed") {
        return c.json({ error: "Terminal operation failed" }, 404);
      }
      return await projectAdmission.withWorkspace(getResourceOwnerId(c, principal), ref.workspaceId, "write", async () => (
        c.json({ tab: await options.runtime.updateTabUiState!(ref, input) })
      ));
    } catch (error) { return requestFailure(c, error); }
  });

  app.post("/workspaces/:workspaceId/tabs/:tabId/paste-assets", pasteLimit, async (c) => {
    try {
      if (!options.homePath) return c.json({ error: "Terminal operation unavailable" }, 503);
      const ref = terminalRefFromParams(c.req.param("workspaceId"), c.req.param("tabId"));
      const input = PasteAssetsSchema.parse(await c.req.json());
      const principal = options.getPrincipal(c);
      if (isHerdrTerminalRef(ref)) {
        // Herdr terminals run as the owner on this machine, so a pasted file under
        // the Matrix home is readable there. Owner only: never preview delegation.
        const herdr = options.herdrTerminals;
        if (!herdr || terminalRuntimeOwnerAccess(principal, options.terminalOwnerIds) !== "allowed" || !(await herdr.listed(ref))) {
          return c.json({ error: "Terminal operation failed" }, 404);
        }
        return c.json({ assets: await savePasteAssets(options.homePath, input, "") });
      }
      return await projectAdmission.withWorkspace(getResourceOwnerId(c, principal), ref.workspaceId, "write", async () => {
        const workspace = (await options.runtime.listWorkspaces()).find((candidate) => candidate.id === ref.workspaceId);
        const tab = workspace?.tabs.find((candidate) => candidate.id === ref.tabId);
        if (!tab) return c.json({ error: "Terminal operation failed" }, 404);
        return c.json({ assets: await savePasteAssets(options.homePath!, input, tab.cwd) });
      });
    } catch (error) { return requestFailure(c, error); }
  });

  app.get("/workspaces/:workspaceId/deletion-impact", async (c) => {
    try {
      const workspaceId = TerminalWorkspaceIdSchema.parse(c.req.param("workspaceId"));
      return c.json(await options.runtime.deletionImpact(workspaceId));
    } catch (error) { return requestFailure(c, error); }
  });

  app.delete("/workspaces/:workspaceId", deleteLimit, async (c) => {
    try {
      const workspaceId = TerminalWorkspaceIdSchema.parse(c.req.param("workspaceId"));
      const body = DeleteWorkspaceSchema.parse(await c.req.json());
      const principal = options.getPrincipal(c);
      return await projectAdmission.withWorkspace(getResourceOwnerId(c, principal), workspaceId, "run", async () => {
        const impact = await options.runtime.deletionImpact(workspaceId);
        if (impact.runningTabs > 0 && !body.confirmTerminate) {
          return c.json({ error: "terminal_termination_confirmation_required", ...impact }, 409);
        }
        options.managedLaunch?.fenceWorkspace(workspaceId);
        await options.runtime.deleteWorkspace(workspaceId, body);
        return c.body(null, 204);
      });
    } catch (error) { return requestFailure(c, error); }
  });

  return app;
}

async function savePasteAssets(homePath: string, input: z.infer<typeof PasteAssetsSchema>, cwd: string) {
  const assets = [];
  for (const asset of input.assets) {
    const bytes = input.kind === "file" && asset.dataBase64 === "" ? new Uint8Array() : decodeBase64(asset.dataBase64);
    assets.push(await saveTerminalPasteAsset({ homePath, cwd, bytes, contentType: asset.mimeType, filename: asset.name, kind: input.kind }));
  }
  return assets;
}

function decodeBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 === 1) {
    throw new z.ZodError([{ code: "custom", path: ["dataBase64"], message: "Invalid base64" }]);
  }
  return Buffer.from(value, "base64");
}

function terminalRefFromParams(workspaceId: string, tabId: string) {
  return TerminalRefSchema.parse({ workspaceId, tabId });
}

function requestFailure(c: Parameters<typeof runtimeFailure>[0], error: unknown) {
  if (error instanceof Error && error.name === "BodyLimitError") {
    return c.json({ error: "Request body is too large" }, 413);
  }
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return c.json({ error: "Invalid request" }, 400);
  }
  const shellFailure = toShellError(error);
  if (shellFailure.code === "invalid_request" || shellFailure.code === "unsupported_media_type") {
    return c.json({ error: "Invalid request" }, 400);
  }
  if (shellFailure.code === "payload_too_large") {
    return c.json({ error: "Request body is too large" }, 413);
  }
  return runtimeFailure(c, error);
}

function runtimeFailure(c: {
  json: (
    body: { error: string | { code: string; message: string } },
    status: 400 | 404 | 409 | 413 | 429 | 500 | 503,
    headers?: Record<string, string>,
  ) => Response;
}, error: unknown) {
  console.error("[gateway] terminal workspace request failed", error);
  // The runtime's own tab rate limit (agent launches share it): the same answer as the route's limiter.
  if (error instanceof TerminalRateLimitedError) {
    return c.json(
      { error: { code: "rate_limited", message: "Too many terminals opened at once" } },
      429,
      { "Retry-After": String(error.retryAfterSeconds) },
    );
  }
  if (error instanceof ProjectFenceError) {
    if (error.code === "invalid") return c.json({ error: "Invalid request" }, 400);
    if (["not_found", "conflict", "fenced", "scope_required"].includes(error.code)) {
      return c.json({ error: "Terminal operation unavailable" }, 409);
    }
    return c.json({ error: "Terminal operation unavailable" }, 503);
  }
  if (error instanceof TerminalRuntimeError) {
    if (error.code === "invalid_request") return c.json({ error: "Invalid request" }, 400);
    if (error.code === "not_found") return c.json({ error: "Terminal operation failed" }, 404);
    if (error.code === "conflict") return c.json({ error: "terminal_revision_conflict" }, 409);
    if (error.code === "confirmation_required") {
      return c.json({ error: "terminal_termination_confirmation_required" }, 409);
    }
    if (error.code === "capacity") return c.json({ error: "terminal_capacity_reached" }, 409);
    if (error.code === "unavailable") return c.json({ error: "Terminal operation unavailable" }, 503);
  }
  return c.json({ error: "Terminal operation failed" }, 500);
}
