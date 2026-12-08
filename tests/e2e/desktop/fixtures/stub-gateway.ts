// Minimal gateway stub implementing the contract subset the Operator desktop
// app consumes (specs/094-electron-macos-shell/contracts/gateway-contract.md).
// Device auth approves instantly; one project with tasks; one fake zellij echo
// session with sequence-numbered output; scripted kernel stream.
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { resolve } from "node:path";
import { readBuildSource } from "../../../../scripts/release/build-source.mjs";
import { terminalSnapshotFrame } from "./terminal-snapshot";
import { createSystemInfoFixture } from "./system-info";
import {
  AgentThreadSnapshotSchema,
  ProjectAgentWorkspaceSchema,
  RuntimeSummarySchema,
  type AgentThreadSnapshot,
  type ProjectAgentWorkspace,
  type RuntimeSummary,
  type SpeechCapabilitiesResponse,
  type TaskAgentSummary,
} from "@matrix-os/contracts";

export interface StubGateway {
  url: string;
  port: number;
  sendTerminalOutput(data: string, session?: "matrix-task-1" | "matrix-review"): void;
  setConversationBusy(id: string, busy: boolean): void;
  setProjectLifecycle(lifecycle: "active" | "archived" | "deleted"): void;
  setKernelResponseDelay(delayMs: number): void;
  setBuildCommit(commit: string): void;
  setSystemInfo(info: Record<string, unknown>): void;
  disconnectKernel(): void;
  close(): Promise<void>;
  state: {
    deviceCodeRequests: number;
    tokenRequests: number;
    speechCapabilityRequests: number;
    speechTranscriptionRequests: number;
    terminalInputs: string[];
    terminalInputEvents: Array<{ session: string; data: string }>;
    terminalResizeEvents: Array<{ session: string; cols: number; rows: number }>;
    kernelMessages: Array<Record<string, unknown>>;
    codingAgentCreates: Array<Record<string, unknown>>;
    taskUpdates: Array<Record<string, unknown>>;
    runtimeSelections: string[];
    deletedConversationIds: string[];
    kernelConnections: number;
  };
}

export interface StubGatewayOptions {
  /** Serve one app through the owner launch path: catalog path, session token, and its page. */
  installedApp?: { slug: string; title: string; readData?(key: string): string | null };
  /** Serve real Files endpoints behind the isolated fixture's bearer check. */
  ownerFiles?: RequestListener;
  appSharing?: {
    appId: string;
    organizationId: string;
    registrationIncarnation: string;
    readiness: Record<string, unknown>;
    activeShare: Record<string, unknown>;
    stoppedShare: Record<string, unknown>;
    preflight: Record<string, unknown>;
  };
  identity?: { userId: string; handle: string; displayName: string };
  organizationManagement?: {
    organizations: Array<Record<string, unknown>>;
    members: Record<string, Array<Record<string, unknown>>>;
    invitations: Record<string, Array<Record<string, unknown>>>;
  };
  terminalSnapshotAnsi?: string;
  speechCapabilities?: SpeechCapabilitiesResponse;
  speechTranscript?: string;
  speechTranscriptionDelayMs?: number;
  rootFileEntries?: Array<{
    name: string;
    type: "directory" | "file";
    children?: number;
    size?: number;
    modified: string;
  }>;
}

const TOKEN = "stub-token-1";
const REVIEW_TOKEN = "stub-review-token-with-enough-entropy-1";
const NOW = "2026-07-08T00:00:00.000Z";
const HERMES_NOW = Date.parse("2026-08-12T10:30:00.000Z");
const TERMINAL_WORKSPACE_ID = `tws_${"a".repeat(32)}`;
const TERMINAL_TAB_IDS = [
  `tt_${"1".repeat(32)}`,
  `tt_${"2".repeat(32)}`,
  `tt_${"3".repeat(32)}`,
] as const;

const HERMES_CONVERSATIONS = [
  {
    id: "hermes-desktop-index",
    preview: "Plan the persistent Desktop conversation experience",
    messageCount: 2,
    createdAt: HERMES_NOW - 60_000,
    updatedAt: HERMES_NOW,
  },
  {
    id: "hermes-provider-check",
    preview: "Verify provider switching remains intact",
    messageCount: 2,
    createdAt: HERMES_NOW - 3_600_000,
    updatedAt: HERMES_NOW - 1_800_000,
  },
] as const;
const TERMINAL_TAB_ID = TERMINAL_TAB_IDS[0];
const TERMINAL_REF = { workspaceId: TERMINAL_WORKSPACE_ID, tabId: TERMINAL_TAB_ID };

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch (err: unknown) {
    console.warn("[stub-gateway] failed to parse request body:", err instanceof Error ? err.message : String(err));
    return {};
  }
}

const TASKS = [
  {
    id: "task_auth",
    projectSlug: "matrix-os",
    title: "Fix the failing auth tests",
    description: "",
    status: "todo",
    priority: "high",
    order: 1,
    parentTaskId: null,
    linkedSessionId: "sess-orch-1",
    linkedWorktreeId: null,
    previewIds: [],
    tags: ["auth"],
    updatedAt: new Date(0).toISOString(),
    revision: 1,
  },
  {
    id: "task_polish",
    projectSlug: "matrix-os",
    title: "Polish the board design",
    description: "",
    status: "running",
    priority: "normal",
    order: 1,
    parentTaskId: null,
    linkedSessionId: null,
    linkedWorktreeId: null,
    previewIds: [],
    tags: [] as string[],
    updatedAt: new Date(0).toISOString(),
    revision: 1,
  },
];

function codingAgentThread(prompt = "Fix the failing auth tests"): AgentThreadSnapshot["thread"] {
  return {
    id: "thread_operator_1",
    providerId: "codex",
    title: prompt.slice(0, 120),
    status: "completed",
    attention: "completed",
    projectId: "matrix-os",
    terminalRef: TERMINAL_REF,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function codingAgentTaskThread(
  id: string,
  taskId: string,
  title: string,
  status: AgentThreadSnapshot["thread"]["status"],
): AgentThreadSnapshot["thread"] {
  return {
    id,
    providerId: "codex",
    title,
    status,
    attention: status === "completed" ? "completed" : "none",
    projectId: "matrix-os",
    taskId,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

export function codingAgentProjectWorkspace(
  tasks: readonly (Pick<TaskAgentSummary, "id" | "revision"> & { status: unknown })[] = TASKS,
): ProjectAgentWorkspace {
  const authTask = tasks.find((task) => task.id === "task_auth") ?? TASKS[0];
  const polishTask = tasks.find((task) => task.id === "task_polish") ?? TASKS[1];
  return ProjectAgentWorkspaceSchema.parse({
    project: {
      id: "matrix-os",
      label: "Matrix OS",
      status: "available",
      taskCount: 2,
      threadCount: 3,
      attentionCount: 0,
      updatedAt: NOW,
    },
    tasks: {
      items: [
        {
          id: "task_auth",
          projectId: "matrix-os",
          title: "Fix the failing auth tests",
          status: authTask.status,
          priority: "high",
          order: 0,
          threadCount: 2,
          activeThreadCount: 1,
          attentionCount: 0,
          latestThreadAt: NOW,
          revision: authTask.revision,
        },
        {
          id: "task_polish",
          projectId: "matrix-os",
          title: "Polish the board design",
          status: polishTask.status,
          priority: "normal",
          order: 1,
          threadCount: 0,
          activeThreadCount: 0,
          attentionCount: 0,
          revision: polishTask.revision,
        },
      ],
      hasMore: false,
      limit: 50,
    },
    projectThreads: {
      items: [codingAgentThread()],
      hasMore: false,
      limit: 50,
    },
    taskThreads: {
      items: [
        codingAgentTaskThread(
          "thread_task_auth_1",
          "task_auth",
          "Investigate auth callback",
          "running",
        ),
        codingAgentTaskThread(
          "thread_task_auth_2",
          "task_auth",
          "Verify token refresh",
          "completed",
        ),
      ],
      hasMore: false,
      limit: 50,
    },
    updatedAt: NOW,
  });
}

export function codingAgentSnapshot(prompt = "Fix the failing auth tests"): AgentThreadSnapshot {
  const thread = codingAgentThread(prompt);
  return AgentThreadSnapshotSchema.parse({
    thread,
    events: {
      items: [
        {
          type: "thread.created",
          eventId: "evt_operator_created",
          threadId: thread.id,
          occurredAt: NOW,
          thread,
        },
        {
          type: "user.message",
          eventId: "evt_operator_user_message",
          threadId: thread.id,
          occurredAt: NOW,
          messageId: "msg_operator_user_1",
          text: prompt,
          clientRequestId: "req_operator_user_1",
        },
        {
          type: "assistant.text.delta",
          eventId: "evt_operator_text",
          threadId: thread.id,
          occurredAt: NOW,
          messageId: "msg_operator_1",
          delta: "Done - all tests pass.",
        },
        {
          type: "assistant.text.completed",
          eventId: "evt_operator_text_done",
          threadId: thread.id,
          occurredAt: NOW,
          messageId: "msg_operator_1",
        },
        {
          type: "terminal.bound",
          eventId: "evt_operator_terminal",
          threadId: thread.id,
          occurredAt: NOW,
          terminalRef: TERMINAL_REF,
        },
        {
          type: "thread.completed",
          eventId: "evt_operator_completed",
          threadId: thread.id,
          occurredAt: NOW,
          outcome: "completed",
        },
      ],
      hasMore: false,
      limit: 200,
    },
  });
}

function codingAgentToolHeavySnapshot(prompt: string): AgentThreadSnapshot {
  const thread = codingAgentThread(prompt);
  const toolEvents = Array.from({ length: 9 }, (_, index) => {
    const toolCallId = `tool_mat_348_${index}`;
    const displayNames = [
      "Read conversation renderer",
      "Search transcript tests",
      "Inspect shared contracts",
      "Run focused tests",
      "Review composer states",
      "Check accessibility labels",
      "Build Desktop renderer",
      "Verify narrow viewport",
      "Summarize validation",
    ];
    return [
      {
        type: "tool.started" as const,
        eventId: `evt_mat_348_tool_${index}_started`,
        threadId: thread.id,
        occurredAt: NOW,
        toolCallId,
        displayName: displayNames[index],
        kind: index === 3 || index === 6 ? "shell" : "read",
      },
      {
        type: "tool.completed" as const,
        eventId: `evt_mat_348_tool_${index}_completed`,
        threadId: thread.id,
        occurredAt: NOW,
        toolCallId,
        outcome: "success" as const,
      },
    ];
  }).flat();
  return AgentThreadSnapshotSchema.parse({
    thread,
    events: {
      items: [
        { type: "thread.created", eventId: "evt_mat_348_created", threadId: thread.id, occurredAt: NOW, thread },
        {
          type: "user.message",
          eventId: "evt_mat_348_user",
          threadId: thread.id,
          occurredAt: NOW,
          messageId: "msg_mat_348_user",
          text: prompt,
          clientRequestId: "req_mat_348_user",
        },
        {
          type: "assistant.text.delta",
          eventId: "evt_mat_348_intro",
          threadId: thread.id,
          occurredAt: NOW,
          messageId: "msg_mat_348_intro",
          delta: "I’ll trace the current transcript hierarchy and composer behavior, then validate the result in the built Desktop app.",
        },
        { type: "assistant.text.completed", eventId: "evt_mat_348_intro_done", threadId: thread.id, occurredAt: NOW, messageId: "msg_mat_348_intro" },
        ...toolEvents,
        {
          type: "assistant.text.delta",
          eventId: "evt_mat_348_result",
          threadId: thread.id,
          occurredAt: NOW,
          messageId: "msg_mat_348_result",
          delta: "The focused tests and production Desktop build pass. Historical tool activity is grouped, while the final result remains visible and selectable.",
        },
        { type: "assistant.text.completed", eventId: "evt_mat_348_result_done", threadId: thread.id, occurredAt: NOW, messageId: "msg_mat_348_result" },
        { type: "thread.completed", eventId: "evt_mat_348_completed", threadId: thread.id, occurredAt: NOW, outcome: "completed" },
      ],
      hasMore: false,
      limit: 200,
    },
  });
}

function codingAgentTaskSnapshot(
  id: string,
  taskId: string,
  title: string,
  status: AgentThreadSnapshot["thread"]["status"],
): AgentThreadSnapshot {
  const thread = codingAgentTaskThread(id, taskId, title, status);
  return AgentThreadSnapshotSchema.parse({
    thread,
    events: {
      items: [
        {
          type: "thread.created",
          eventId: `evt_${id}_created`,
          threadId: id,
          occurredAt: NOW,
          thread,
        },
        ...(id === "thread_task_auth_1" ? [
          {
            type: "user.message",
            eventId: "evt_task_auth_user",
            threadId: id,
            occurredAt: NOW,
            messageId: "msg_task_auth_user",
            clientRequestId: "req_task_auth_user",
            text: "Trace why the OAuth callback drops the return path.",
            attachments: [{
              id: "att_auth_callback",
              kind: "file",
              label: "auth-callback.ts",
              path: "packages/platform/src/auth-callback.ts",
              mimeType: "text/typescript",
              sizeBytes: 4_812,
            }],
          },
          {
            type: "assistant.text.delta",
            eventId: "evt_task_auth_assistant",
            threadId: id,
            occurredAt: NOW,
            messageId: "msg_task_auth_assistant",
            delta: "I found the return path being discarded during callback validation. I’ll preserve the verified destination and add a regression test.",
          },
          {
            type: "assistant.text.completed",
            eventId: "evt_task_auth_assistant_done",
            threadId: id,
            occurredAt: NOW,
            messageId: "msg_task_auth_assistant",
          },
          {
            type: "tool.started",
            eventId: "evt_task_auth_tool",
            threadId: id,
            occurredAt: NOW,
            toolCallId: "tool_task_auth_read",
            displayName: "Read auth callback",
            kind: "read",
          },
          {
            type: "tool.completed",
            eventId: "evt_task_auth_tool_done",
            threadId: id,
            occurredAt: NOW,
            toolCallId: "tool_task_auth_read",
            outcome: "success",
          },
        ] : []),
      ],
      hasMore: false,
      limit: 200,
    },
  });
}

export function codingAgentSummary(): RuntimeSummary {
  return RuntimeSummarySchema.parse({
    runtime: {
      id: "rt_operator",
      label: "Operator stub",
      status: "available",
      channel: "dev",
      ownerHandle: "neo",
    },
    capabilities: [
      { id: "codingAgentsRuntimeSummary", enabled: true },
      { id: "codingAgentsDesktopWorkspace", enabled: true },
      { id: "codingAgentsProjectWorkspace", enabled: true },
      { id: "codingAgentsConversationView", enabled: true },
      { id: "codingAgentsKanbanView", enabled: true },
      { id: "codingAgentsSameThreadTurns", enabled: true },
      { id: "codingAgentsThreadCreate", enabled: true },
      { id: "codingAgentsReview", enabled: true },
      { id: "codingAgentsFiles", enabled: true },
      { id: "codingAgentsSourceControl", enabled: true },
      { id: "codingAgentsPreview", enabled: true },
      { id: "codingAgentsNativeMobileTerminal", enabled: true },
    ],
    providers: [
      {
        id: "codex",
        displayName: "Codex",
        kind: "codex",
        availability: "available",
        installStatus: "installed",
        authStatus: "authenticated",
        supportedModes: ["default", "plan"],
        defaultMode: "default",
        setupActions: [],
        lastCheckedAt: NOW,
      },
      {
        id: "pi",
        displayName: "Pi",
        kind: "pi",
        availability: "available",
        installStatus: "installed",
        authStatus: "authenticated",
        supportedModes: ["default"],
        defaultMode: "default",
        setupActions: [],
        lastCheckedAt: NOW,
      },
    ],
    projects: {
      items: [{
        id: "matrix-os",
        label: "Matrix OS",
        status: "available",
        taskCount: 2,
        threadCount: 3,
        attentionCount: 0,
        updatedAt: NOW,
      }],
      hasMore: false,
      limit: 50,
    },
    activeThreads: {
      items: [codingAgentThread()],
      hasMore: false,
      limit: 50,
    },
    attentionThreads: {
      items: [],
      hasMore: false,
      limit: 50,
    },
    terminalWorkspaces: {
      items: [
        {
          id: TERMINAL_WORKSPACE_ID,
          scope: "project",
          projectId: "matrix-os",
          canonicalSize: { cols: 120, rows: 40 },
          status: "running",
          revision: 1,
          createdAt: NOW,
          updatedAt: NOW,
          tabs: [{
            id: TERMINAL_TAB_ID,
            workspaceId: TERMINAL_WORKSPACE_ID,
            name: "Matrix shell",
            cwd: "projects/matrix-os",
            status: "running",
            revision: 1,
            order: 0,
            createdAt: NOW,
            updatedAt: NOW,
          }],
        },
      ],
      hasMore: false,
      limit: 50,
    },
    previewSessions: {
      items: [{
        id: "preview-operator-1",
        label: "Matrix OS web",
        status: "running",
        origin: "https://preview.matrix-os.test",
        updatedAt: NOW,
      }],
      hasMore: false,
      limit: 50,
    },
    recentActivity: {
      items: [],
      hasMore: false,
      limit: 100,
    },
    limits: {
      maxPromptBytes: 96 * 1024,
      maxAttachmentCount: 8,
      maxTerminalInputBytes: 64 * 1024,
      maxListItems: 50,
    },
    serverTime: NOW,
  });
}

export async function startStubGateway(options: StubGatewayOptions = {}): Promise<StubGateway> {
  const systemInfo = createSystemInfoFixture(readBuildSource(resolve(import.meta.dirname, "../../../.."))?.commit ?? "unknown");
  const tasks = TASKS.map((task) => ({ ...task, tags: [...task.tags] }));
  const terminalTabs: Array<Record<string, unknown>> = [
    {
      id: TERMINAL_TAB_IDS[0],
      workspaceId: TERMINAL_WORKSPACE_ID,
      name: "matrix-task-1",
      cwd: "projects/matrix-os",
      status: "active",
      revision: 1,
      order: 0,
      placement: "active",
      visualStatus: "running",
      createdAt: "2026-07-08T08:30:00.000Z",
      updatedAt: NOW,
    },
    {
      id: TERMINAL_TAB_IDS[1],
      workspaceId: TERMINAL_WORKSPACE_ID,
      name: "matrix-review",
      cwd: "projects/matrix-os",
      status: "degraded",
      revision: 1,
      order: 1,
      placement: "background",
      visualStatus: "waiting",
      createdAt: "2026-07-08T08:15:00.000Z",
      updatedAt: NOW,
    },
    {
      id: TERMINAL_TAB_IDS[2],
      workspaceId: TERMINAL_WORKSPACE_ID,
      name: "matrix-closed",
      cwd: "projects/matrix-os",
      status: "exited",
      revision: 1,
      order: 2,
      placement: "background",
      visualStatus: "finished",
      createdAt: "2026-07-08T07:45:00.000Z",
      updatedAt: NOW,
    },
  ];
  let nextTerminalTabNumber = 4;
  let projectLifecycle: "active" | "archived" | "deleted" = "active";
  const state: StubGateway["state"] = {
    deviceCodeRequests: 0,
    tokenRequests: 0,
    speechCapabilityRequests: 0,
    speechTranscriptionRequests: 0,
    terminalInputs: [],
    terminalInputEvents: [],
    terminalResizeEvents: [],
    kernelMessages: [],
    codingAgentCreates: [],
    taskUpdates: [],
    runtimeSelections: [],
    deletedConversationIds: [],
    kernelConnections: 0,
  };
  const initialToken = options.ownerFiles ? randomUUID() : TOKEN;
  let currentToken = initialToken;
  const organizationManagement = options.organizationManagement ? structuredClone(options.organizationManagement) : null;
  let appReadinessChecked = false;
  let appShareActive = false;
  const activeTerminalOutputs: Partial<Record<string, (data: string) => void>> = {};
  const terminalOutputSequences: Record<string, number> = {};
  let createdHermesConversation = false;
  const hermesConversationContexts = new Map<string, Map<string, string>>([
    [initialToken, new Map()],
    [REVIEW_TOKEN, new Map()],
  ]);
  const busyHermesConversations = new Set<string>();
  const deletedHermesConversations = new Set<string>();
  let kernelResponseDelayMs = 0;
  const currentConversationContexts = () => hermesConversationContexts.get(currentToken)!;
  const conversationContextProjection = (id: string) =>
    currentConversationContexts().get(id) === "matrix-os"
      ? {
          projectId: "matrix-os",
          projectName: "Matrix OS",
          projectKind: "github",
          repositoryLabel: "FinnaAI/matrix-os",
          status: projectLifecycle === "active" ? "ready" : "unavailable",
        }
      : undefined;

  const server: Server = createServer((req, res) => {
    void handle(req, res);
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (req.method === "POST" && path === "/api/auth/device/code") {
      state.deviceCodeRequests += 1;
      await readBody(req);
      json(res, 200, {
        deviceCode: "stub-device-code",
        userCode: "STUB-1234",
        verificationUri: "https://example.test/activate",
        expiresIn: 600,
        interval: 1,
      });
      return;
    }

    if (req.method === "POST" && path === "/api/auth/device/token") {
      state.tokenRequests += 1;
      await readBody(req);
      json(res, 200, {
        accessToken: initialToken,
        expiresAt: Date.now() + 3_600_000,
        userId: options.identity?.userId ?? "user-1",
        handle: options.identity?.handle ?? "neo",
        displayName: options.identity?.displayName ?? "Thomas Anderson",
      });
      return;
    }

    if (req.method === "GET" && path === "/api/chats") {
      json(res, 200, { items: [] });
      return;
    }

    if (req.method === "GET" && path === "/") {
      html(
        res,
        200,
        `<!doctype html>
          <html>
            <body style="margin:0;background:#083344;color:#ecfeff;font:600 20px system-ui;display:grid;place-items:center;min-height:100vh">
              <main style="text-align:center">
                <div>Stub Hosted Shell</div>
                <small style="display:block;margin-top:8px;font-size:13px;color:#a5f3fc">Canvas preview</small>
              </main>
            </body>
          </html>`,
      );
      return;
    }

    // The launch URL is a session-token capability, not a bearer route.
    if (options.installedApp && req.method === "GET" && path === `/apps/${options.installedApp.slug}/`) {
      if (url.searchParams.get("launch") !== "stub-launch") { json(res, 403, { error: "forbidden" }); return; }
      const readOnLoad = Boolean(options.installedApp.readData);
      if (readOnLoad) res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-popups allow-downloads");
      html(res, 200, `<!doctype html><html><head><title>${options.installedApp.title} page</title></head>`
        + `<body><h1>${options.installedApp.title} app</h1>`
        + (readOnLoad ? "<script>window.openedFile = window.MatrixOS.files.openRequest()</script>" : "")
        + "</body></html>");
      return;
    }

    // Everything below requires the bearer header (verifies header injection).
    const syntheticOrganizationRoute = organizationManagement && path.startsWith("/api/organizations");
    if (req.headers.authorization !== `Bearer ${currentToken}` && !syntheticOrganizationRoute) {
      json(res, 401, { error: "unauthorized" });
      return;
    }

    if (options.installedApp?.readData && req.method === "POST" && path === "/api/bridge/data") {
      const { action, app, key } = await readBody(req);
      if (app !== options.installedApp.slug || typeof key !== "string") json(res, 400, {});
      else if (action === "read") json(res, 200, { value: options.installedApp.readData(key) });
      else json(res, 200, { ok: true });
      return;
    }

    if (options.ownerFiles && path.startsWith("/api/files/")) {
      options.ownerFiles(req, res);
      return;
    }

    if (options.appSharing && path.startsWith(`/api/collaboration/apps/${options.appSharing.appId}/`)) {
      const appPath = `/api/collaboration/apps/${options.appSharing.appId}`;
      if (req.method === "GET" && path === `${appPath}/readiness`) {
        json(res, 200, appReadinessChecked ? options.appSharing.readiness : null);
        return;
      }
      if (req.method === "GET" && path === `${appPath}/readiness/registration`) {
        json(res, 200, { registrationIncarnation: options.appSharing.registrationIncarnation });
        return;
      }
      if (req.method === "POST" && path === `${appPath}/readiness/check`) {
        appReadinessChecked = true;
        json(res, 200, options.appSharing.readiness);
        return;
      }
      if (req.method === "GET" && path === `${appPath}/share`) {
        json(res, 200, appShareActive ? options.appSharing.activeShare : null);
        return;
      }
      if (req.method === "POST" && path === `${appPath}/share/preflight`) {
        json(res, 200, options.appSharing.preflight);
        return;
      }
      if (req.method === "POST" && path === `${appPath}/share`) {
        const body = await readBody(req);
        if (!appReadinessChecked || body.organizationId !== options.appSharing.organizationId) {
          json(res, 400, { error: "invalid_share" });
          return;
        }
        appShareActive = true;
        json(res, 200, options.appSharing.activeShare);
        return;
      }
      if (req.method === "DELETE" && path === `${appPath}/share`) {
        appShareActive = false;
        json(res, 200, options.appSharing.stoppedShare);
        return;
      }
    }

    if (req.method === "GET" && path === "/api/speech/capabilities" && options.speechCapabilities) {
      state.speechCapabilityRequests += 1;
      json(res, 200, options.speechCapabilities);
      return;
    }

    if (req.method === "POST" && path === "/api/speech/transcriptions" && options.speechTranscript) {
      state.speechTranscriptionRequests += 1;
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const requestId = Buffer.concat(chunks).toString("utf8")
        .match(/sp_[0-9]{13}_[A-Za-z0-9_-]{16,64}/)?.[0];
      if (!requestId) {
        json(res, 400, { error: { code: "invalid_request", message: "Invalid speech request" } });
        return;
      }
      const delayMs = options.speechTranscriptionDelayMs ?? 0;
      if (delayMs > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
      json(res, 200, {
        contractVersion: 1,
        requestId,
        status: "succeeded",
        outcome: "transcript",
        text: options.speechTranscript,
        audioDurationMs: 500,
      });
      return;
    }

    if (req.method === "GET" && path === "/api/auth/computers") {
      json(res, 200, {
        items: [
          {
            handle: "neo",
            runtimeSlot: "primary",
            label: "Main Computer",
            availability: "available",
            kind: "customer",
            gatewayPath: "/vm/neo",
            capabilities: [],
          },
          {
            handle: "neo-review",
            runtimeSlot: "review",
            label: "Additional Computer",
            availability: "available",
            kind: "preview",
            gatewayPath: "/vm/neo-review?runtime=review",
            capabilities: [],
          },
        ],
        selectedSlot: currentToken === REVIEW_TOKEN ? "review" : "primary",
        hasMore: false,
        limit: 20,
      });
      return;
    }

    if (req.method === "GET" && path === "/api/organizations") {
      json(res, 200, { complete: true, organizations: organizationManagement?.organizations ?? [] });
      return;
    }

    const organizationRoute = /^\/api\/organizations\/(org_[A-Za-z0-9_-]+)$/.exec(path);
    const membersRoute = /^\/api\/organizations\/(org_[A-Za-z0-9_-]+)\/members$/.exec(path);
    const memberRoute = /^\/api\/organizations\/(org_[A-Za-z0-9_-]+)\/members\/(user_[A-Za-z0-9_-]+)$/.exec(path);
    const invitationsRoute = /^\/api\/organizations\/(org_[A-Za-z0-9_-]+)\/invitations$/.exec(path);
    const invitationRoute = /^\/api\/organizations\/(org_[A-Za-z0-9_-]+)\/invitations\/([A-Za-z0-9_:-]+)$/.exec(path);
    const resendRoute = /^\/api\/organizations\/(org_[A-Za-z0-9_-]+)\/invitations\/([A-Za-z0-9_:-]+)\/resend$/.exec(path);
    if (organizationManagement && req.method === "GET" && membersRoute) {
      json(res, 200, { members: organizationManagement.members[membersRoute[1]!] ?? [] });
      return;
    }
    if (organizationManagement && req.method === "GET" && invitationsRoute) {
      json(res, 200, { invitations: organizationManagement.invitations[invitationsRoute[1]!] ?? [] });
      return;
    }
    if (organizationManagement && req.method === "PATCH" && organizationRoute) {
      const body = await readBody(req);
      const organization = organizationManagement.organizations.find((candidate) => candidate.organizationId === organizationRoute[1]);
      if (organization && typeof body.name === "string") organization.name = body.name;
      json(res, 200, { ok: true });
      return;
    }
    if (organizationManagement && req.method === "PATCH" && path.endsWith("/logo")) {
      for await (const _chunk of req) { /* bounded by the production route; fixture only drains the request */ }
      json(res, 200, { ok: true });
      return;
    }
    if (organizationManagement && req.method === "POST" && invitationsRoute) {
      const body = await readBody(req);
      const invitations = organizationManagement.invitations[invitationsRoute[1]!] ??= [];
      const addresses = Array.isArray(body.emailAddresses) ? body.emailAddresses : [];
      for (const emailAddress of addresses) invitations.push({
        invitationId: `orginv_fixture_${invitations.length + 1}`,
        emailAddress,
        role: body.role,
        createdAt: NOW,
        expiresAt: "2026-11-08T00:00:00.000Z",
      });
      json(res, 200, { ok: true });
      return;
    }
    if (organizationManagement && req.method === "POST" && resendRoute) {
      await readBody(req);
      json(res, 200, { ok: true });
      return;
    }
    if (organizationManagement && req.method === "DELETE" && invitationRoute) {
      const invitations = organizationManagement.invitations[invitationRoute[1]!] ?? [];
      organizationManagement.invitations[invitationRoute[1]!] = invitations.filter((invitation) => invitation.invitationId !== invitationRoute[2]);
      json(res, 200, { ok: true });
      return;
    }
    if (organizationManagement && req.method === "PATCH" && memberRoute) {
      const body = await readBody(req);
      const target = (organizationManagement.members[memberRoute[1]!] ?? []).find((candidate) => candidate.actorId === memberRoute[2]);
      if (target && (body.role === "org:admin" || body.role === "org:member")) target.role = body.role;
      json(res, 200, { ok: true });
      return;
    }
    if (organizationManagement && req.method === "DELETE" && memberRoute) {
      const members = organizationManagement.members[memberRoute[1]!] ?? [];
      organizationManagement.members[memberRoute[1]!] = members.filter((candidate) => candidate.actorId !== memberRoute[2]);
      json(res, 200, { ok: true });
      return;
    }
    if (organizationManagement && req.method === "DELETE" && organizationRoute) {
      organizationManagement.organizations = organizationManagement.organizations.filter((candidate) => candidate.organizationId !== organizationRoute[1]);
      json(res, 200, { ok: true });
      return;
    }

    if (req.method === "GET" && path === "/api/conversations") {
      json(res, 200, [
        ...(createdHermesConversation ? [{
          id: "hermes-new-conversation",
          preview: "",
          messageCount: 0,
          createdAt: HERMES_NOW + 60_000,
          updatedAt: HERMES_NOW + 60_000,
        }] : []),
        ...HERMES_CONVERSATIONS
          .filter((conversation) => !deletedHermesConversations.has(conversation.id))
          .map((conversation) => ({
            ...conversation,
            ...(conversationContextProjection(conversation.id)
              ? { context: conversationContextProjection(conversation.id) }
              : {}),
          })),
      ]);
      return;
    }
    if (req.method === "POST" && path === "/api/conversations") {
      await readBody(req);
      createdHermesConversation = true;
      json(res, 201, { id: "hermes-new-conversation" });
      return;
    }
    if (req.method === "DELETE" && path.startsWith("/api/conversations/")) {
      await readBody(req);
      const id = decodeURIComponent(path.slice("/api/conversations/".length));
      const exists = HERMES_CONVERSATIONS.some((candidate) => candidate.id === id)
        && !deletedHermesConversations.has(id);
      if (!exists) {
        json(res, 404, { error: { code: "conversation_not_found" } });
        return;
      }
      if (busyHermesConversations.has(id)) {
        json(res, 409, { error: { code: "conversation_busy" } });
        return;
      }
      deletedHermesConversations.add(id);
      state.deletedConversationIds.push(id);
      json(res, 200, { ok: true });
      return;
    }
    if (req.method === "PATCH" && path.endsWith("/context") && path.startsWith("/api/conversations/")) {
      const id = decodeURIComponent(path.slice("/api/conversations/".length, -"/context".length));
      const body = await readBody(req);
      if (!HERMES_CONVERSATIONS.some((candidate) => candidate.id === id)) {
        json(res, 404, { error: { code: "conversation_not_found" } });
        return;
      }
      if (body.projectId === null) {
        currentConversationContexts().delete(id);
        json(res, 200, { context: null });
        return;
      }
      if (body.projectId !== "matrix-os" || projectLifecycle !== "active") {
        json(res, 409, { error: { code: "project_unavailable" } });
        return;
      }
      currentConversationContexts().set(id, "matrix-os");
      json(res, 200, {
        context: {
          projectId: "matrix-os",
          projectName: "Matrix OS",
          projectKind: "github",
          repositoryLabel: "FinnaAI/matrix-os",
          status: "ready",
        },
      });
      return;
    }
    if (req.method === "GET" && path.startsWith("/api/conversations/")) {
      const id = decodeURIComponent(path.slice("/api/conversations/".length));
      const conversation = HERMES_CONVERSATIONS.find(
        (candidate) => candidate.id === id && !deletedHermesConversations.has(id),
      );
      if (!conversation) {
        json(res, 404, { error: "Conversation not found" });
        return;
      }
      json(res, 200, {
        id,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        totalCount: 2,
        messages: [
          {
            index: 0,
            role: "user",
            content: conversation.preview,
            contentTruncated: false,
            timestamp: conversation.createdAt,
          },
          {
            index: 1,
            role: "assistant",
            content: id === "hermes-desktop-index"
              ? "The canonical Gateway conversation is ready to continue."
              : "Provider controls remain independent from the conversation index.",
            contentTruncated: false,
            timestamp: conversation.updatedAt,
          },
        ],
        hasMore: false,
        limit: 50,
        ...(conversationContextProjection(id)
          ? { context: conversationContextProjection(id) }
          : {}),
      });
      return;
    }

    if (req.method === "POST" && path === "/api/auth/runtime-selection") {
      const body = await readBody(req);
      if (body.slot !== "review") {
        json(res, 404, { error: "Computer unavailable" });
        return;
      }
      state.runtimeSelections.push("review");
      currentToken = REVIEW_TOKEN;
      json(res, 200, {
        accessToken: REVIEW_TOKEN,
        expiresAt: Date.now() + 3_600_000,
        handle: "neo-review",
        slot: "review",
      });
      return;
    }

    if (req.method === "POST" && path === "/api/auth/app-session") {
      await readBody(req);
      res.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": [
          "matrix_app_session=stub-app-session; Path=/; HttpOnly; SameSite=Lax",
          "matrix_native_app_session=stub-native-session; Path=/; HttpOnly; SameSite=Lax",
        ],
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "GET" && path === "/api/workspace/projects") {
      const visibility = url.searchParams.get("visibility") ?? "active";
      const visible = projectLifecycle !== "deleted" && (
        visibility === "all" ||
        (visibility === "active" && projectLifecycle === "active") ||
        (visibility === "archived" && projectLifecycle === "archived")
      );
      json(res, 200, {
        projects: visible ? [{
          slug: "matrix-os",
          name: "Matrix OS",
          kind: "github",
          github: { owner: "FinnaAI", repo: "matrix-os" },
          ...(projectLifecycle === "archived" ? { archivedAt: NOW } : {}),
        }] : [],
      });
      return;
    }
    if (req.method === "POST" && path === "/api/projects/matrix-os/actions") {
      const body = await readBody(req);
      if (body.type === "archive") projectLifecycle = "archived";
      else if (body.type === "restore") projectLifecycle = "active";
      else if (body.type === "delete" && body.confirmation === "Matrix OS") projectLifecycle = "deleted";
      else {
        json(res, 400, { error: "Project action is invalid", code: "invalid_request" });
        return;
      }
      json(res, 200, { ok: true, action: body.type, projectSlug: "matrix-os" });
      return;
    }
    if (req.method === "GET" && path === "/api/settings/skills") {
      json(res, 200, [
        { name: "code-review", file: ".agents/skills/code-review/SKILL.md", enabled: true },
        { name: "ship-stack", file: ".agents/skills/ship-stack/SKILL.md", enabled: true },
        { name: "design-critique", file: ".agents/skills/design-critique/SKILL.md", enabled: true },
      ]);
      return;
    }
    if (req.method === "GET" && path === "/api/files/list") {
      const folder = url.searchParams.get("path") ?? "";
      const entries = folder === "workspaces/matrix-os/packages"
        ? [
            { name: "gateway", type: "directory", children: 14, modified: NOW },
            { name: "kernel", type: "directory", children: 9, modified: NOW },
          ]
        : folder === "workspaces/matrix-os"
        ? [
            { name: "packages", type: "directory", children: 2, modified: NOW },
            { name: "package.json", type: "file", size: 9_420, modified: NOW },
          ]
        : folder === "workspaces"
        ? [
            { name: "matrix-os", type: "directory", children: 18, modified: NOW },
            { name: "t3code", type: "directory", children: 12, modified: "2026-07-30T17:00:00.000Z" },
            { name: "README.md", type: "file", size: 4_862, modified: NOW },
          ]
        : options.rootFileEntries ?? [
            { name: "workspaces", type: "directory", children: 3, modified: NOW },
            { name: "apps", type: "directory", children: 7, modified: "2026-07-31T16:00:00.000Z" },
            { name: "system", type: "directory", children: 9, modified: "2026-07-29T12:00:00.000Z" },
            { name: "SOUL.md", type: "file", size: 2_741, modified: NOW },
          ];
      json(res, 200, { entries });
      return;
    }
    if (req.method === "GET" && path === "/api/files/stat") {
      json(res, 200, { size: 58 });
      return;
    }
    if (req.method === "GET" && path === "/api/files/blob") {
      res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
      res.end("# Matrix OS\n\nMatrix OS is your AI operating system.\n");
      return;
    }
    if (path === "/api/projects/matrix-os/tasks" && req.method === "GET") {
      json(res, 200, { tasks, nextCursor: null });
      return;
    }
    if (path === "/api/projects/matrix-os/commits" && req.method === "GET") {
      const shellSha = "a".repeat(40);
      const historySha = "b".repeat(40);
      const baseSha = "c".repeat(40);
      json(res, 200, {
        commits: [
          {
            sha: shellSha,
            parents: [historySha],
            author: "Hamed",
            timestamp: NOW,
            subject: "feat(desktop): add project-centric shell",
            refs: ["main"],
            tags: [],
            head: true,
          },
          {
            sha: historySha,
            parents: [baseSha],
            author: "Matrix",
            timestamp: "2026-07-07T23:45:00.000Z",
            subject: "fix(gateway): bound commit history",
            refs: ["origin/main"],
            tags: ["desktop-v1"],
            head: false,
          },
          {
            sha: baseSha,
            parents: [],
            author: "Matrix",
            timestamp: "2026-07-07T23:30:00.000Z",
            subject: "chore: initialize remote workspace",
            refs: [],
            tags: [],
            head: false,
          },
        ],
        nextCursor: null,
      });
      return;
    }
    if (path.startsWith("/api/projects/matrix-os/tasks/") && req.method === "PATCH") {
      const id = path.split("/").pop();
      const body = await readBody(req);
      const task = tasks.find((candidate) => candidate.id === id);
      if (!task) {
        json(res, 404, { error: "not found" });
        return;
      }
      const status = typeof body.status === "string" ? body.status : task.status;
      const order = typeof body.order === "number" ? body.order : task.order;
      Object.assign(task, { status, order, revision: task.revision + 1 });
      state.taskUpdates.push({ taskId: task.id, ...body });
      json(res, 200, { task });
      return;
    }
    if (path === "/api/projects/matrix-os/tasks" && req.method === "POST") {
      const body = await readBody(req);
      json(res, 201, {
        task: {
          ...tasks[0],
          id: `task-${Date.now()}`,
          title: typeof body.title === "string" ? body.title : "New task",
          status: typeof body.status === "string" ? body.status : "todo",
          linkedSessionId: null,
          tags: [],
        },
      });
      return;
    }
    if (req.method === "GET" && path === "/api/terminal/workspaces") {
      json(res, 200, {
        workspaces: [{
          id: TERMINAL_WORKSPACE_ID,
          scope: "project",
          projectId: "matrix-os",
          canonicalSize: { cols: 120, rows: 40 },
          status: "running",
          revision: terminalTabs.length,
          createdAt: "2026-07-08T07:45:00.000Z",
          updatedAt: NOW,
          tabs: terminalTabs,
        }],
      });
      return;
    }
    if (req.method === "POST" && path === "/api/terminal/workspaces/ensure") {
      json(res, 200, {
        workspace: {
          id: TERMINAL_WORKSPACE_ID,
          scope: "project",
          projectId: "matrix-os",
          canonicalSize: { cols: 120, rows: 40 },
          status: "running",
          revision: terminalTabs.length,
          createdAt: "2026-07-08T07:45:00.000Z",
          updatedAt: NOW,
          tabs: terminalTabs,
        },
      });
      return;
    }
    if (req.method === "POST" && path === `/api/terminal/workspaces/${TERMINAL_WORKSPACE_ID}/tabs`) {
      const body = await readBody(req);
      const suffix = nextTerminalTabNumber.toString(16).padStart(32, "0");
      nextTerminalTabNumber += 1;
      const tab = {
        id: `tt_${suffix}`,
        workspaceId: TERMINAL_WORKSPACE_ID,
        name: typeof body.name === "string" ? body.name : "new-shell",
        cwd: typeof body.cwd === "string" ? body.cwd : "projects",
        status: "active",
        revision: 1,
        order: terminalTabs.length,
        placement: "active",
        visualStatus: "running",
        createdAt: NOW,
        updatedAt: NOW,
      };
      terminalTabs.push(tab);
      json(res, 201, { tab });
      return;
    }
    if (req.method === "GET" && path === "/api/auth/ws-token") {
      json(res, 200, {
        token: "stub-ws-token",
        expiresAt: Date.now() + 60_000,
      });
      return;
    }
    if (req.method === "GET" && path === "/api/coding-agents/summary") {
      json(res, 200, codingAgentSummary());
      return;
    }
    if (
      req.method === "GET"
      && path === "/api/coding-agents/projects/matrix-os/workspace"
    ) {
      json(res, 200, codingAgentProjectWorkspace(tasks));
      return;
    }
    if (req.method === "GET" && path === "/api/coding-agents/notification-preferences") {
      json(res, 200, {
        preferences: {
          attentionPush: {
            approval: true,
            input: true,
            failed: true,
            completed: true,
          },
        },
      });
      return;
    }
    if (req.method === "GET" && path === "/api/coding-agents/reviews") {
      json(res, 200, {
        items: [{
          id: "rev_operator_1",
          projectId: "matrix-os",
          worktreeId: "wt_abcdef123456",
          status: "reviewing",
          pullRequestNumber: 917,
          round: 2,
          maxRounds: 3,
          reviewer: "matrix-reviewer",
          implementer: "matrix-implementer",
          findings: { total: 2, high: 0, medium: 1, low: 1 },
          updatedAt: NOW,
        }],
        hasMore: false,
        limit: 50,
      });
      return;
    }
    if (req.method === "GET" && path === "/api/coding-agents/reviews/rev_operator_1") {
      json(res, 200, {
        review: {
          id: "rev_operator_1",
          projectId: "matrix-os",
          worktreeId: "wt_abcdef123456",
          status: "reviewing",
          pullRequestNumber: 917,
          round: 2,
          maxRounds: 3,
          reviewer: "matrix-reviewer",
          implementer: "matrix-implementer",
          findings: { total: 2, high: 0, medium: 1, low: 1 },
          updatedAt: NOW,
        },
        files: {
          items: [{
            path: "desktop/src/renderer/src/features/coding-agents/AgentWorkspace.tsx",
            status: "modified",
            additions: 48,
            deletions: 22,
            partial: false,
            hunks: [{
              id: "hunk_operator_1",
              oldStart: 1548,
              oldLines: 3,
              newStart: 1548,
              newLines: 5,
              heading: "Contextual inspector",
              partial: false,
              lines: [
                { kind: "context", oldLine: 1548, newLine: 1548, content: "<aside aria-label=\"Conversation tools\">" },
                { kind: "remove", oldLine: 1549, content: "<AgentWorkspaceStack>" },
                { kind: "add", newLine: 1549, content: "<AgentConversationInspector" },
              ],
            }],
            findings: [{
              id: "MEDIUM-1",
              severity: "medium",
              line: 1549,
              summary: "Keep contextual tools keyboard accessible.",
            }],
          }],
          hasMore: false,
          limit: 100,
        },
        partial: false,
        updatedAt: NOW,
      });
      return;
    }
    if (req.method === "POST" && path === "/api/coding-agents/threads") {
      const body = await readBody(req);
      state.codingAgentCreates.push(body);
      const prompt = typeof body.prompt === "string" ? body.prompt : undefined;
      json(res, 201, prompt?.startsWith("MAT-348:") ? codingAgentToolHeavySnapshot(prompt) : codingAgentSnapshot(prompt));
      return;
    }
    if (req.method === "GET" && path === "/api/coding-agents/threads/thread_operator_1") {
      json(res, 200, codingAgentSnapshot());
      return;
    }
    if (req.method === "GET" && path === "/api/coding-agents/threads/thread_task_auth_1") {
      json(res, 200, codingAgentTaskSnapshot(
        "thread_task_auth_1",
        "task_auth",
        "Investigate auth callback",
        "running",
      ));
      return;
    }
    if (req.method === "GET" && path === "/api/coding-agents/threads/thread_task_auth_2") {
      json(res, 200, codingAgentTaskSnapshot(
        "thread_task_auth_2",
        "task_auth",
        "Verify token refresh",
        "completed",
      ));
      return;
    }
    if (req.method === "GET" && path === "/api/integrations/available") {
      json(res, 200, [
        { id: "gmail", name: "Gmail", category: "Google Workspace" },
        { id: "github", name: "GitHub", category: "Developer tools" },
        { id: "slack", name: "Slack", category: "Communication" },
        { id: "twitter", name: "X", category: "Social" },
      ]);
      return;
    }
    if (req.method === "GET" && path === "/api/integrations") {
      json(res, 200, [{
        id: "7d3f6f1e-2b3c-4a5d-8e9f-0a1b2c3d4e5f",
        service: "gmail",
        account_label: "Matrix OS Team",
        account_email: "team@matrix-os.com",
        status: "active",
        connected_at: "2026-07-08T00:00:00.000Z",
      }]);
      return;
    }
    if (path === "/api/sessions") {
      json(res, 200, {
        sessions: [
          { id: "sess-orch-1", name: "Task 1 session", runtime: { terminalRef: TERMINAL_REF } },
          { id: "sess-orch-2", name: "Orchestrator-only", runtime: {} },
        ],
        nextCursor: null,
      });
      return;
    }
    if (options.installedApp && req.method === "POST" && path === `/api/apps/${options.installedApp.slug}/session-token`) {
      await readBody(req);
      json(res, 200, { launchUrl: `/apps/${options.installedApp.slug}/?launch=stub-launch`, expiresAt: Date.now() + 120_000 });
      return;
    }
    if (path === "/api/apps") {
      const apps: Array<Record<string, unknown>> = [
        { slug: "notes", name: "Notes", category: "productivity" },
        { slug: "pomodoro", name: "Pomodoro", category: "productivity" },
        // An app the owner built: Matrix default apps cannot start sharing.
        { slug: "team-tracker", name: "Team Tracker", category: "productivity" },
      ];
      json(res, 200, {
        apps: apps.map((app) => app.slug === options.installedApp?.slug
          ? { ...app, path: `/files/apps/${app.slug}/index.html` } : app),
      });
      return;
    }
    if (path === "/api/system/info") {
      json(res, 200, systemInfo.read());
      return;
    }
    json(res, 404, { error: "not found" });
  }

  const terminalWss = new WebSocketServer({ noServer: true });
  const kernelWss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    // WS upgrades carry the bearer header via the app's header injection.
    if (req.headers.authorization !== `Bearer ${currentToken}`) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    if (url.pathname === "/ws/terminal/tab") {
      terminalWss.handleUpgrade(req, socket, head, (ws) => {
        runTerminalTab(
          ws,
          url.searchParams.get("workspaceId") ?? "",
          url.searchParams.get("tabId") ?? "",
        );
      });
      return;
    }
    if (url.pathname === "/ws") {
      kernelWss.handleUpgrade(req, socket, head, (ws) => {
        runKernel(ws);
      });
      return;
    }
    socket.destroy();
  });

  function runTerminalTab(ws: WebSocket, workspaceId: string, tabId: string): void {
    let seq = terminalOutputSequences[tabId] ?? 0;
    const terminalRef = { workspaceId, tabId };
    const tab = terminalTabs.find((candidate) => candidate.id === tabId);
    if (workspaceId !== TERMINAL_WORKSPACE_ID || !tab) {
      ws.send(JSON.stringify({ type: "error", terminalRef, code: "terminal_not_found", message: "Terminal not found" }));
      ws.close();
      return;
    }
    const session = typeof tab.name === "string" ? tab.name : tabId;
    const revision = typeof tab.revision === "number" ? tab.revision : 1;
    ws.send(JSON.stringify({
      type: "attached",
      terminalRef,
      canonicalSize: { cols: 120, rows: 40 },
      revision,
      nextSeq: seq,
    }));
    const sendOutput = (data: string) => {
      seq += 1;
      terminalOutputSequences[tabId] = seq;
      ws.send(JSON.stringify({ type: "output", terminalRef, revision, seq, data }));
    };
    activeTerminalOutputs[session] = sendOutput;
    ws.once("close", () => {
      if (activeTerminalOutputs[session] === sendOutput) delete activeTerminalOutputs[session];
    });
    sendOutput("stub-shell$ ");
    if (options.terminalSnapshotAnsi !== undefined) {
      seq += 1;
      terminalOutputSequences[tabId] = seq;
      ws.send(JSON.stringify(terminalSnapshotFrame(terminalRef, revision, seq, options.terminalSnapshotAnsi)));
    }
    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch (err: unknown) {
        console.warn(
          "[stub-gateway] failed to parse terminal websocket frame:",
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
      const ref = msg.terminalRef as Record<string, unknown> | undefined;
      if (ref?.workspaceId !== workspaceId || ref.tabId !== tabId) return;
      if (msg.type === "input" && typeof msg.data === "string") {
        state.terminalInputs.push(msg.data);
        state.terminalInputEvents.push({ session, data: msg.data });
        // Echo back like a shell, with deterministic seq numbering.
        sendOutput(msg.data.replace(/\r/g, "\r\nran!\r\nstub-shell$ "));
      } else if (
        msg.type === "resize"
        && typeof msg.cols === "number"
        && typeof msg.rows === "number"
      ) {
        state.terminalResizeEvents.push({ session, cols: msg.cols, rows: msg.rows });
      } else if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", terminalRef, revision }));
      } else if (msg.type === "resize") {
        const size = msg.size as Record<string, unknown> | undefined;
        const cols = typeof size?.cols === "number" ? size.cols : 120;
        const rows = typeof size?.rows === "number" ? size.rows : 40;
        state.terminalResizeEvents.push({ session, cols, rows });
        ws.send(JSON.stringify({
          type: "canonical-size",
          terminalRef,
          revision,
          canonicalSize: { cols, rows },
        }));
      }
    });
  }

  function runKernel(ws: WebSocket): void {
    state.kernelConnections += 1;
    let activeConversationId: string | null = null;
    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch (err: unknown) {
        console.warn(
          "[stub-gateway] failed to parse kernel websocket frame:",
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
      state.kernelMessages.push(msg);
      if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
        return;
      }
      if (msg.type === "switch_session" && typeof msg.sessionId === "string") {
        activeConversationId = msg.sessionId;
        return;
      }
      if (msg.type === "message") {
        const requestId = typeof msg.requestId === "string" ? msg.requestId : "r1";
        ws.send(JSON.stringify({ type: "kernel:init", sessionId: "kernel-sess-1", requestId }));
        ws.send(JSON.stringify({ type: "kernel:text", text: "On it. ", requestId }));
        ws.send(JSON.stringify({ type: "kernel:tool_start", tool: "Bash", requestId }));
        ws.send(JSON.stringify({ type: "kernel:tool_end", input: { command: "ls" }, requestId }));
        const finish = () => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const response = activeConversationId
            && currentConversationContexts().get(activeConversationId) === "matrix-os"
            ? "Repository context: FinnaAI/matrix-os"
            : "Done — all tests pass.";
          ws.send(JSON.stringify({ type: "kernel:text", text: response, requestId }));
          ws.send(JSON.stringify({ type: "kernel:result", data: "ok", requestId }));
        };
        if (kernelResponseDelayMs > 0) setTimeout(finish, kernelResponseDelayMs);
        else finish();
      }
    });
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    state,
    setBuildCommit: systemInfo.setBuildCommit,
    setSystemInfo: systemInfo.setSystemInfo,
    sendTerminalOutput: (data, session = "matrix-task-1") => activeTerminalOutputs[session]?.(data),
    setConversationBusy: (id, busy) => {
      if (busy) busyHermesConversations.add(id);
      else busyHermesConversations.delete(id);
    },
    setProjectLifecycle: (lifecycle) => {
      projectLifecycle = lifecycle;
    },
    setKernelResponseDelay: (delayMs) => {
      kernelResponseDelayMs = delayMs;
    },
    disconnectKernel: () => {
      for (const client of kernelWss.clients) client.terminate();
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const client of terminalWss.clients) client.terminate();
        for (const client of kernelWss.clients) client.terminate();
        terminalWss.close();
        kernelWss.close();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
