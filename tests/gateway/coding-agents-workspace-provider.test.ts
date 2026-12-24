import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  AgentThreadEventSchema,
  AgentThreadSnapshotSchema,
  AgentThreadSummarySchema,
  CODEX_VERIFIED_NPM_PACKAGE,
  SafeSetupActionSchema,
  type AgentThreadEvent,
} from "../../packages/contracts/src/index.js";
import { createCodingAgentProviderRegistry } from "../../packages/gateway/src/coding-agents/provider-registry.js";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store.js";
import {
  createWorkspaceCodingAgentProvider,
  createWorkspaceCodingAgentProviderSet,
} from "../../packages/gateway/src/coding-agents/workspace-provider.js";
import type { RequestPrincipal } from "../../packages/gateway/src/request-principal.js";
import { matrixTerminalShellScript } from "../../packages/gateway/src/shell/zellij-config.js";

const execFileAsync = promisify(execFile);

const ownerPrincipal: RequestPrincipal = { userId: "owner_user", source: "jwt" };
const baseNow = new Date("2026-07-06T12:00:00.000Z");
const runtimeCreatedAt = "2026-07-06T12:00:00.500Z";
const TEST_TERMINAL_REF = {
  workspaceId: "tws_00000000000000000000000000000001",
  tabId: "tt_00000000000000000000000000000001",
} as const;

const createBody = {
  providerId: "codex",
  prompt: "Inspect the failing tests and propose a small fix.",
  projectId: "repo-main",
  taskId: "task_abc123",
  worktreeId: "wt_abc123def456",
  mode: "default",
  approvalPolicy: "on_request",
  sandboxMode: "workspace_write",
  clientRequestId: "req_workspace_1",
} as const;

function workspaceSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "sess_workspace_1",
    kind: "agent",
    projectSlug: "repo-main",
    taskId: "task_abc123",
    worktreeId: "wt_abc123def456",
    agent: "codex",
    runtime: {
      type: "zellij",
      status: "running",
      zellijSession: "matrix-agent-workspace-1",
      createdAt: runtimeCreatedAt,
    },
    terminalRef: TEST_TERMINAL_REF,
    startedAt: baseNow.toISOString(),
    lastActivityAt: baseNow.toISOString(),
    transcriptPath: "/home/matrix/home/system/sessions/sess_workspace_1.jsonl",
    attachedClients: 0,
    writeMode: "owner",
    ownerId: ownerPrincipal.userId,
    ...overrides,
  };
}

describe("coding agent workspace provider", () => {
  it.each([404, 503])("project deletion accepts only missing sessions, not runtime failure (%s)", async (status) => {
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex", agent: "codex",
      runtime: { startSession: vi.fn(), stopSession: vi.fn(async () => ({
        ok: false as const, status, error: { code: status === 404 ? "not_found" : "unavailable", message: "Session unavailable" },
      })) },
    });
    const result = provider.abortThread!({
      principal: ownerPrincipal,
      thread: AgentThreadSummarySchema.parse({ id: "thread_delete", providerId: "codex", title: "Delete", status: "running", attention: "none", createdAt: baseNow.toISOString(), updatedAt: baseNow.toISOString() }),
      requireRuntimeStop: true, clientRequestId: "req_delete", now: () => baseNow, nextEventId: () => "evt_delete",
    });
    if (status === 404) await expect(result).resolves.toHaveLength(2);
    else await expect(result).rejects.toThrow("Workspace provider abort failed");
  });

  it("bounds a hung cancellation without claiming the remote tool stopped", async () => {
    vi.useFakeTimers();
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex", agent: "codex",
      runtime: { startSession: vi.fn(), stopSession: vi.fn(() => new Promise(() => undefined)) },
    });
    let outcome = "pending";
    const task = Promise.resolve(provider.abortThread!({
      principal: ownerPrincipal,
      thread: AgentThreadSummarySchema.parse({ id: "thread_cancel", providerId: "codex", title: "Cancel", status: "running", attention: "none", createdAt: baseNow.toISOString(), updatedAt: baseNow.toISOString() }),
      clientRequestId: "req_cancel_hung", now: () => baseNow, nextEventId: () => "evt_cancel",
    })).then(() => { outcome = "reported_aborted"; }, () => { outcome = "unconfirmed"; });
    try {
      await vi.advanceTimersByTimeAsync(5_001);
      expect(outcome).toBe("unconfirmed");
      await task;
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses device authentication for the remote Codex connect action", async () => {
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex",
      agent: "codex",
      runtime: {
        startSession: vi.fn(),
        stopSession: vi.fn(),
      },
    });

    const actions = await provider.buildSetupAction?.({
      principal: ownerPrincipal,
      now: () => baseNow,
      signal: AbortSignal.timeout(1_000),
    });

    expect(actions?.find((action) => action.id === "codex_connect")?.command).toBe(
      'sh -lc \'export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"; export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"; codex login --device-auth\'',
    );
  });

  it.each([
    ["claude", "@anthropic-ai/claude-code@latest", "claude"],
    ["codex", CODEX_VERIFIED_NPM_PACKAGE, "codex login"],
  ] as const)("returns bounded foreground install and connect actions for %s", async (
    agent,
    installPackage,
    connectCommand,
  ) => {
    const provider = createWorkspaceCodingAgentProvider({
      providerId: agent,
      agent,
      runtime: {
        startSession: vi.fn(),
        stopSession: vi.fn(),
      },
    });

    const actions = await provider.buildSetupAction?.({
      principal: ownerPrincipal,
      now: () => baseNow,
      signal: AbortSignal.timeout(1_000),
    });

    expect(actions).toHaveLength(2);
    expect(actions?.map((action) => SafeSetupActionSchema.parse(action))).toEqual([
      expect.objectContaining({
        id: `${agent}_install`,
        kind: "foreground_terminal",
        label: `Install ${agent === "claude" ? "Claude" : "Codex"}`,
        command: expect.stringContaining(installPackage),
      }),
      expect.objectContaining({
        id: `${agent}_connect`,
        kind: "foreground_terminal",
        label: `Connect ${agent === "claude" ? "Claude" : "Codex"}`,
        command: expect.stringContaining(connectCommand),
      }),
    ]);
    for (const action of actions ?? []) {
      expect(action.command).toContain(
        'MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"',
      );
      expect(action.command).toContain('PATH="$MATRIX_NODE_PREFIX/bin:$PATH"');
      expect(action.command).not.toContain('exec "${SHELL:-sh}" -l');
    }
    expect(JSON.stringify(actions)).not.toMatch(/api[_ -]?key|bearer|token|secret|password/i);
  });

  it("hands a cancelled Codex connect action back to generated interactive Bash", async () => {
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex",
      agent: "codex",
      runtime: {
        startSession: vi.fn(),
        stopSession: vi.fn(),
      },
    });
    const actions = await provider.buildSetupAction?.({
      principal: ownerPrincipal,
      now: () => baseNow,
      signal: AbortSignal.timeout(1_000),
    });
    const connectAction = actions?.find((action) => action.id === "codex_connect");
    expect(connectAction).toBeDefined();

    const testDir = await mkdtemp(join(tmpdir(), "matrix-agent-connect-shell-"));
    const runtimeBin = join(testDir, "runtime", "bin");
    const wrapperPath = join(testDir, "matrix-terminal-shell");
    const zshrcPath = join(testDir, ".zshrc");
    const bashrcPath = join(testDir, "bashrc");
    const promptLabelPath = join(testDir, "prompt-label.mjs");
    const tracePath = join(testDir, "shell-trace.txt");
    try {
      await writeFile(bashrcPath, "# generated test bashrc\n");
      await writeFile(promptLabelPath, "");
      await writeFile(wrapperPath, matrixTerminalShellScript(zshrcPath, bashrcPath, promptLabelPath));
      await mkdir(runtimeBin, { recursive: true });
      await writeFile(join(runtimeBin, "codex"), `#!/bin/sh
printf 'connect-args=%s\\n' "$*" >> "$MATRIX_TEST_TRACE"
exit 130
`);
      await writeFile(join(runtimeBin, "bash"), `#!/bin/sh
printf 'bash-args=%s\\n' "$*" >> "$MATRIX_TEST_TRACE"
printf 'bash-prompt=%s\\n' "\${MATRIX_TERMINAL_PROMPT:-}" >> "$MATRIX_TEST_TRACE"
exit 0
`);
      await writeFile(join(runtimeBin, "sh"), `#!/bin/sh
exec /bin/sh "$@"
`);
      await Promise.all([
        chmod(wrapperPath, 0o700),
        chmod(join(runtimeBin, "codex"), 0o700),
        chmod(join(runtimeBin, "bash"), 0o700),
        chmod(join(runtimeBin, "sh"), 0o700),
      ]);

      await execFileAsync("/bin/bash", [
        wrapperPath,
        "/bin/sh",
        "-c",
        connectAction!.command,
      ], {
        env: {
          ...process.env,
          MATRIX_NODE_PREFIX: join(testDir, "runtime"),
          MATRIX_TERMINAL_PROMPT: "owner-handle:\\w$ ",
          MATRIX_TEST_TRACE: tracePath,
          PATH: runtimeBin,
          SHELL: join(runtimeBin, "bash"),
        },
      });
      const trace = await readFile(tracePath, "utf8");

      expect(trace).toContain("connect-args=login --device-auth");
      expect(trace).not.toContain("bash-args=-l");
      expect(trace).toContain(`bash-args=--noprofile --rcfile ${bashrcPath} -i`);
      expect(trace).toContain("bash-prompt=owner-handle:\\w$ ");
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("projects setup actions through the registry for a missing configured provider", async () => {
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "claude",
      agent: "claude",
      runtime: {
        startSession: vi.fn(),
        stopSession: vi.fn(),
      },
    });
    const registry = createCodingAgentProviderRegistry({
      providers: [provider],
      agentCredentials: {
        getStatus: vi.fn(async () => ({
          systemAgent: "hermes" as const,
          activeAgents: ["hermes"] as const,
          routingExplanation: "Provider state is runtime-owned.",
          agents: [{
            agent: "claude" as const,
            status: "missing" as const,
            coordinationRole: "core_agent" as const,
            workflows: ["core_agent" as const],
            degradedWorkflows: ["core_agent" as const],
            verifiedAt: null,
            nextAction: "Connect the configured provider",
          }],
        })),
      },
      now: () => baseNow,
    });

    const [summary] = await registry.listProviders(ownerPrincipal);

    expect(summary).toMatchObject({
      id: "claude",
      availability: "setup_required",
      installStatus: "missing",
      authStatus: "missing",
      setupActions: [
        expect.objectContaining({ id: "claude_install", kind: "foreground_terminal" }),
        expect.objectContaining({ id: "claude_connect", kind: "foreground_terminal" }),
      ],
    });
  });

  it("includes configured Claude and Codex providers in the executable set", async () => {
    const runtime = {
      startSession: vi.fn(),
      stopSession: vi.fn(),
    };

    const providers = createWorkspaceCodingAgentProviderSet({
      agents: ["claude", "codex"],
      runtime,
    });

    expect(providers.registryProviders.map((provider) => provider.providerId)).toEqual(["claude", "codex"]);
    expect(providers.executionProviders.map((provider) => provider.providerId)).toEqual(["claude", "codex"]);

    const claude = providers.registryProviders[0]!;
    expect(await claude.getSummary?.({
      principal: ownerPrincipal,
      now: () => baseNow,
      signal: AbortSignal.timeout(1_000),
    })).toMatchObject({
      id: "claude",
      availability: "available",
    });
    runtime.startSession.mockResolvedValueOnce({
      ok: true,
      status: 201,
      session: workspaceSession({ agent: "claude" }),
    });
    const started = await claude.startThread({
      principal: ownerPrincipal,
      thread: AgentThreadSummarySchema.parse({
        id: "thread_claude_blocked",
        providerId: "claude",
        title: "Coding agent run",
        status: "queued",
        attention: "none",
        projectId: createBody.projectId,
        taskId: createBody.taskId,
        createdAt: baseNow.toISOString(),
        updatedAt: baseNow.toISOString(),
      }),
      request: {
        ...createBody,
        providerId: "claude",
        clientRequestId: "req_workspace_claude_blocked",
      },
      now: () => baseNow,
      nextEventId: () => "evt_claude_sandboxed",
    });
    const startedEvents = Array.isArray(started) ? started : started.events;
    expect(startedEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "thread.status", status: "running" }),
      expect.objectContaining({
        type: "terminal.bound",
        terminalRef: TEST_TERMINAL_REF,
      }),
    ]));
    expect(runtime.startSession).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({ agent: "claude" }),
    }));
  });

  it("runs Antigravity through its own ACP adapter, not a terminal session, and does not list it yet", async () => {
    const runtime = { startSession: vi.fn(), stopSession: vi.fn() };
    const probe = vi.fn(async () => ({ state: "signed_out" as const }));
    expect(() => createWorkspaceCodingAgentProviderSet({ agents: ["antigravity"], runtime }))
      .toThrow("Antigravity readiness probe is required");

    const providers = createWorkspaceCodingAgentProviderSet({ agents: ["claude", "antigravity"], runtime, antigravity: { probe } });
    expect(providers.executionProviders.map((provider) => provider.providerId)).toEqual(["claude", "antigravity"]);
    // Chat catalogs and provider summaries advertise Antigravity in a later layer.
    expect(providers.registryProviders.map((provider) => provider.providerId)).toEqual(["claude"]);

    const antigravity = providers.executionProviders[1]!;
    const started = await antigravity.startThread({
      principal: ownerPrincipal,
      thread: AgentThreadSummarySchema.parse({
        id: "thread_antigravity_signed_out", providerId: "antigravity", title: "Coding agent run",
        status: "queued", attention: "none", createdAt: baseNow.toISOString(), updatedAt: baseNow.toISOString(),
      }),
      request: { providerId: "antigravity", prompt: "hi", clientRequestId: "req_agy", sandboxMode: "read_only" },
      now: () => baseNow,
      nextEventId: (() => { let id = 0; return () => `evt_agy_${++id}`; })(),
    });
    const events = Array.isArray(started) ? started : started.events;
    expect(events).toContainEqual(expect.objectContaining({ type: "thread.error", error: expect.objectContaining({ code: "agent_authentication_required" }) }));
    expect(runtime.startSession).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it.each(["pi", "opencode"] as const)(
    "refuses to register %s without an exact credential resolver",
    (agent) => {
      const runtime = { startSession: vi.fn(), stopSession: vi.fn() };

      expect(() => createWorkspaceCodingAgentProviderSet({ agents: [agent], runtime }))
        .toThrow(`${agent === "pi" ? "Pi" : "OpenCode"} credential resolver is required`);
    },
  );

  it("maps Claude sandbox startup failures to safe thread events", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-coding-agent-workspace-provider-"));
    const runtime = {
      startSession: vi.fn(async () => ({
        ok: false,
        status: 503,
        error: { code: "sandbox_unavailable", message: `missing bwrap at ${homePath}` },
      })),
      stopSession: vi.fn(async () => ({ ok: true, session: workspaceSession() })),
    };
    const providers = createWorkspaceCodingAgentProviderSet({
      agents: ["codex", "claude"],
      runtime,
    });
    const threads = createCodingAgentThreadStore({
      homePath,
      now: () => baseNow,
      providers: providers.executionProviders,
    });

    const created = await threads.createThread(ownerPrincipal, {
      ...createBody,
      providerId: "claude",
      clientRequestId: "req_workspace_claude_1",
    });
    expect(created.snapshot.thread).toMatchObject({ status: "failed", attention: "failed" });
    expect(JSON.stringify(created.snapshot)).not.toMatch(/bwrap|\/home\//);
    expect(runtime.startSession).toHaveBeenCalled();
  });

  it("starts structured Codex in the background without publishing a Terminal binding", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-background-provider-"));
    const runtime = {
      startSession: vi.fn(async () => ({ ok: true, status: 201, session: workspaceSession({ runtime: { type: "background", status: "running" }, terminalRef: undefined, backgroundRef: { id: "bg_00000000000000000000000000000001" } }) })),
      stopSession: vi.fn(),
    };
    const threads = createCodingAgentThreadStore({ homePath, now: () => baseNow, providers: [
      createWorkspaceCodingAgentProvider({ providerId: "codex", agent: "codex", runtime,
        codexEvents: { watch: vi.fn(), unwatch: vi.fn() } as never,
        codexControl: {} as never,
      }),
    ] });
    try {
      const created = await threads.createThread(ownerPrincipal, createBody);
      expect(runtime.startSession).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ runtimePreference: "background" }) }));
      expect(created.snapshot.thread.status).toBe("running");
      expect(created.snapshot.thread.terminalRef).toBeUndefined();
      expect(created.snapshot.events.items.some(event => event.type === "terminal.bound")).toBe(false);
    } finally { await rm(homePath, { recursive: true, force: true }); }
  });

  it("starts a workspace agent session and binds the terminal reference to the stored thread", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-coding-agent-workspace-provider-"));
    const runtime = {
      startSession: vi.fn(async () => ({ ok: true, status: 201, session: workspaceSession() })),
      stopSession: vi.fn(async () => ({ ok: true, session: workspaceSession({ runtime: { type: "zellij", status: "exited" } }) })),
    };
    const threads = createCodingAgentThreadStore({
      homePath,
      now: () => baseNow,
      providers: [
        createWorkspaceCodingAgentProvider({
          providerId: "codex",
          agent: "codex",
          runtime,
        }),
      ],
    });

    const created = await threads.createThread(ownerPrincipal, createBody);
    const snapshot = AgentThreadSnapshotSchema.parse(created.snapshot);

    expect(runtime.startSession).toHaveBeenCalledWith({
      ownerScope: { type: "user", id: "owner_user" },
      request: expect.objectContaining({
        agent: "codex",
        kind: "agent",
        projectSlug: "repo-main",
        taskId: "task_abc123",
        worktreeId: "wt_abc123def456",
        prompt: createBody.prompt,
        runtimePreference: "zellij",
        sessionId: expect.stringMatching(/^sess_[A-Za-z0-9_-]+$/),
        mode: "default",
        approvalPolicy: "never",
        sandboxMode: "workspace_write",
      }),
    });
    expect(snapshot.thread).toMatchObject({
      providerId: "codex",
      projectId: "repo-main",
      taskId: "task_abc123",
      terminalRef: TEST_TERMINAL_REF,
      status: "running",
      attention: "none",
    });
    expect(snapshot.events.items.map((event) => event.type)).toEqual([
      "thread.created",
      "user.message",
      "thread.status",
      "terminal.bound",
    ]);
    expect(snapshot.events.items.at(-1)).toMatchObject({
      terminalRef: TEST_TERMINAL_REF,
    });
  });

  it("forwards structured review references to the workspace runtime session", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-coding-agent-workspace-provider-"));
    const runtime = {
      startSession: vi.fn(async () => ({ ok: true, status: 201, session: workspaceSession() })),
      stopSession: vi.fn(async () => ({ ok: true, session: workspaceSession({ runtime: { type: "zellij", status: "exited" } }) })),
    };
    const threads = createCodingAgentThreadStore({
      homePath,
      now: () => baseNow,
      providers: [
        createWorkspaceCodingAgentProvider({
          providerId: "codex",
          agent: "codex",
          runtime,
        }),
      ],
    });

    await threads.createThread(ownerPrincipal, {
      ...createBody,
      clientRequestId: "req_workspace_attachment_1",
      attachments: [
        {
          id: "review:rev_desktop_1:hunk:hunk_1",
          kind: "structured_ref",
          label: "Review hunk 1",
          path: "packages/gateway/src/coding-agents/routes.ts",
        },
      ],
    });

    expect(runtime.startSession).toHaveBeenCalledWith({
      ownerScope: { type: "user", id: "owner_user" },
      request: expect.objectContaining({
        attachments: [
          expect.objectContaining({
            kind: "structured_ref",
            label: "Review hunk 1",
            path: "packages/gateway/src/coding-agents/routes.ts",
          }),
        ],
      }),
    });
  });

  it("maps workspace session startup failures to safe thread errors", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-coding-agent-workspace-provider-"));
    const runtime = {
      startSession: vi.fn(async () => ({
        ok: false,
        status: 503,
        error: { code: "runtime_unavailable", message: "zellij failed in /home/matrix/private" },
      })),
      stopSession: vi.fn(async () => ({ ok: true, session: workspaceSession() })),
    };
    const threads = createCodingAgentThreadStore({
      homePath,
      now: () => baseNow,
      providers: [
        createWorkspaceCodingAgentProvider({
          providerId: "codex",
          agent: "codex",
          runtime,
        }),
      ],
    });

    const created = await threads.createThread(ownerPrincipal, createBody);

    expect(created.snapshot.thread).toMatchObject({ status: "failed", attention: "failed" });
    expect(created.snapshot.events.items.map((event) => event.type)).toEqual([
      "thread.created",
      "user.message",
      "thread.error",
      "thread.completed",
    ]);
    expect(JSON.stringify(created.snapshot)).not.toMatch(/zellij|\/home\/matrix|private/);
  });

  it("interrupts only the active Codex Turn and keeps its deterministic workspace session alive", async () => {
    const markStopped = vi.fn();
    const interruptTurn = vi.fn(async () => undefined);
    const runtime = {
      startSession: vi.fn(async () => ({ ok: true, status: 201, session: workspaceSession() })),
      stopSession: vi.fn(async () => ({ ok: true, session: workspaceSession({ runtime: { type: "zellij", status: "exited" } }) })),
    };
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex",
      agent: "codex",
      runtime,
      codexEvents: {
        healthCheck: vi.fn(async () => ({ ok: true })),
        watch: vi.fn(async () => ({ path: "/tmp/provider-events.jsonl" })),
        unwatch: vi.fn(),
        markStopped,
      },
      codexControl: {
        interruptTurn,
        submitTurn: vi.fn(),
        submitApproval: vi.fn(),
        submitInput: vi.fn(),
      },
    });
    const thread = AgentThreadSummarySchema.parse({
      id: "thread_workspace_1",
      providerId: "codex",
      title: "Coding agent run",
      status: "running",
      attention: "none",
      terminalRef: TEST_TERMINAL_REF,
      createdAt: baseNow.toISOString(),
      updatedAt: baseNow.toISOString(),
    });
    let eventIndex = 0;
    const events = await provider.abortThread?.({
      principal: ownerPrincipal,
      thread,
      clientRequestId: "req_abort_workspace",
      now: () => baseNow,
      nextEventId: () => `evt_abort_${++eventIndex}`,
    });

    expect(interruptTurn).toHaveBeenCalledWith({
      sessionId: "sess_workspace_1",
      clientRequestId: "req_abort_workspace",
    });
    expect(runtime.stopSession).not.toHaveBeenCalled();
    expect(markStopped).not.toHaveBeenCalled();
    expect((events ?? []).map((event: AgentThreadEvent) => AgentThreadEventSchema.parse(event).type)).toEqual([
      "thread.status",
      "thread.completed",
    ]);
    expect(events?.at(-1)).toMatchObject({ type: "thread.completed", outcome: "aborted" });
  });

  it("resumes a running workspace thread through its persisted deterministic session", async () => {
    const sendInput = vi.fn(async () => ({ ok: true, session: workspaceSession() }));
    const submitTurn = vi.fn(async () => undefined);
    const runtime = {
      startSession: vi.fn(async () => ({ ok: true, status: 201, session: workspaceSession() })),
      sendInput,
      stopSession: vi.fn(async () => ({ ok: true, session: workspaceSession() })),
    };
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex",
      agent: "codex",
      runtime,
      codexEvents: {
        healthCheck: vi.fn(async () => ({ ok: true })),
        watch: vi.fn(async () => ({ path: "/tmp/provider-events.jsonl" })),
        unwatch: vi.fn(),
        markStopped: vi.fn(),
      },
      codexControl: {
        submitTurn,
        submitApproval: vi.fn(),
        submitInput: vi.fn(),
      } as never,
    });
    const started = await provider.startThread({
      principal: ownerPrincipal,
      thread: AgentThreadSummarySchema.parse({
        id: "thread_workspace_1",
        providerId: "codex",
        title: "Coding agent run",
        status: "queued",
        attention: "none",
        createdAt: baseNow.toISOString(),
        updatedAt: baseNow.toISOString(),
      }),
      request: createBody,
      now: () => baseNow,
      nextEventId: () => "evt_workspace_start",
    });
    const resumeState = Array.isArray(started) ? undefined : started.resumeState;
    const signal = AbortSignal.timeout(1_000);

    const resumed = await provider.resumeTurn?.({
      principal: ownerPrincipal,
      thread: AgentThreadSummarySchema.parse({
        id: "thread_workspace_1",
        providerId: "codex",
        title: "Coding agent run",
        status: "running",
        attention: "none",
        createdAt: baseNow.toISOString(),
        updatedAt: baseNow.toISOString(),
      }),
      turn: {
        turnId: "turn_workspace_1",
        message: "Continue with the tests.",
        attachments: [{
          id: "file:packages/gateway/src/server.ts",
          kind: "structured_ref",
          label: "Gateway server",
          path: "packages/gateway/src/server.ts",
        }],
      },
      resumeState: resumeState!,
      signal,
      now: () => baseNow,
      nextEventId: () => "evt_workspace_resume",
    });

    expect(resumeState).toEqual({ conversationId: "sess_workspace_1" });
    expect(submitTurn).toHaveBeenCalledWith({
      sessionId: "sess_workspace_1",
      turnId: "turn_workspace_1",
      prompt: [
        "Continue with the tests.",
        "",
        "Context references:",
        "- Gateway server: packages/gateway/src/server.ts",
      ].join("\n"),
      modelOptions: [],
    });
    expect(sendInput).not.toHaveBeenCalled();
    expect(resumed).toMatchObject({
      events: [],
      outcome: "delivered",
      resumeState,
    });
  });

  it("steers an exact active Codex Turn through its deterministic control session", async () => {
    const steerTurn = vi.fn(async () => undefined);
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex",
      agent: "codex",
      runtime: {
        startSession: vi.fn(),
        stopSession: vi.fn(),
      },
      codexControl: {
        steerTurn,
        submitTurn: vi.fn(),
        interruptTurn: vi.fn(),
        submitApproval: vi.fn(),
        submitInput: vi.fn(),
      },
    });
    const thread = AgentThreadSummarySchema.parse({
      id: "thread_workspace_steer_1",
      providerId: "codex",
      title: "Coding agent run",
      status: "running",
      attention: "none",
      createdAt: baseNow.toISOString(),
      updatedAt: baseNow.toISOString(),
    });

    await expect(provider.steerTurn?.({
      principal: ownerPrincipal,
      thread,
      turnId: "turn_workspace_steer_1",
      message: "Focus on the failing test.",
      clientRequestId: "req_workspace_steer_1",
      resumeState: { conversationId: "sess_workspace_steer_1" },
    })).resolves.toBeUndefined();
    expect(steerTurn).toHaveBeenCalledWith({
      sessionId: "sess_workspace_steer_1",
      prompt: "Focus on the failing test.",
      clientRequestId: "req_workspace_steer_1",
    });

    await expect(provider.steerTurn?.({
      principal: ownerPrincipal,
      thread,
      turnId: "turn_workspace_steer_1",
      message: "Stale target.",
      clientRequestId: "req_workspace_steer_stale",
      resumeState: { conversationId: "sess_different_thread" },
    })).rejects.toThrow("Workspace provider steering target changed");
  });

  it.each(["zellij", "background"])("rebuilds a dead %s Codex runner before accepting the next same-thread Turn", async (runtimeType) => {
    const recovered = workspaceSession({ runtime: { type: runtimeType, status: "running", createdAt: runtimeCreatedAt }, ...(runtimeType === "background" ? { terminalRef: undefined } : {}) });
    const startSession = vi.fn(async () => ({ ok: true, status: 201, session: recovered }));
    const submitTurn = vi.fn(async () => {
      const error = new Error("private socket path");
      error.name = "CodexControlUnavailableError";
      throw error;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex",
      agent: "codex",
      runtime: {
        startSession,
        stopSession: vi.fn(),
        getSession: vi.fn(async () => ({ ok: true as const, session: { ...recovered, id: "sess_workspace_dead_1" } })),
      },
      codexEvents: {
        healthCheck: vi.fn(async () => ({ ok: true })),
        watch: vi.fn(async () => ({ path: "/tmp/provider-events.jsonl" })),
        unwatch: vi.fn(),
        markStopped: vi.fn(),
      },
      codexControl: {
        submitTurn,
        interruptTurn: vi.fn(),
        submitApproval: vi.fn(),
        submitInput: vi.fn(),
      },
    });

    await expect(provider.resumeTurn?.({
      principal: ownerPrincipal,
      thread: AgentThreadSummarySchema.parse({
        id: "thread_workspace_dead_1",
        providerId: "codex",
        title: "Coding agent run",
        status: "aborted",
        attention: "none",
        projectId: "repo-main",
        createdAt: baseNow.toISOString(),
        updatedAt: baseNow.toISOString(),
      }),
      turn: {
        turnId: "turn_workspace_recovered_1",
        message: "Continue after cancellation.",
        model: "gpt-5.6-sol",
        modelOptions: [{ id: "effort", value: "high" }],
        approvalPolicy: "never",
        sandboxMode: "full_access",
      },
      resumeState: {
        conversationId: "sess_workspace_dead_1",
        providerThreadId: "native_thread_dead_1",
      },
      signal: AbortSignal.timeout(1_000),
      now: () => baseNow,
      nextEventId: () => "evt_workspace_recovered_1",
    } as never)).resolves.toMatchObject({
      outcome: "delivered",
      events: runtimeType === "background" ? [] : [expect.objectContaining({
        type: "terminal.bound",
        terminalRef: TEST_TERMINAL_REF,
        terminalSessionCreatedAt: workspaceSession().runtime.createdAt,
      })],
      resumeState: {
        conversationId: "sess_workspace_dead_1",
        providerThreadId: "native_thread_dead_1",
      },
    });

    expect(startSession).toHaveBeenCalledWith({
      ownerScope: { type: "user", id: "owner_user" },
      recoveryThreadId: "thread_workspace_dead_1",
      request: expect.objectContaining({
        sessionId: "sess_workspace_dead_1",
        providerThreadId: "native_thread_dead_1",
        agent: "codex",
        prompt: "Continue after cancellation.",
        projectSlug: "repo-main",
        worktreeId: "wt_abc123def456",
        model: "gpt-5.6-sol",
        modelOptions: [{ id: "effort", value: "high" }],
        approvalPolicy: "never",
        sandboxMode: "full_access",
        runtimePreference: "background",
      }),
    });
    expect(warn).toHaveBeenCalledWith(
      "[coding-agents] Codex turn control failed; restarting session",
      { errorName: "CodexControlUnavailableError" },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private socket path");
  });

  it.each(["missing-native", "missing-session", "foreign-owner", "lookup-error", "launch-error", "ambiguous-ack"])("fails cold recovery closed and releases ingestion on %s", async (mode) => {
    const unwatch = vi.fn();
    const startSession = vi.fn(async () => { throw new Error("launch failed"); });
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex", agent: "codex",
      runtime: { startSession, stopSession: vi.fn(), getSession: async () => {
        if (mode === "lookup-error") throw new Error("lookup failed");
        return mode === "missing-session" ? { ok: false } : { ok: true, session: workspaceSession({
          id: "sess_cold", ...(mode === "foreign-owner" ? { ownerId: "someone-else" } : {}),
        }) };
      } } as never,
      codexEvents: { watch: async () => ({ path: "/tmp/events" }), unwatch, markStopped: vi.fn(), healthCheck: async () => ({ ok: true }) },
      codexControl: { submitTurn: async () => { throw Object.assign(new Error("offline"), {
        name: mode === "ambiguous-ack" ? "CodexControlTransportError" : "CodexControlUnavailableError",
      }); } } as never,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(provider.resumeTurn!({
        principal: ownerPrincipal,
        thread: { id: "thread_cold", projectId: "repo-main" },
        turn: { turnId: "turn_cold", message: "continue" },
        resumeState: { conversationId: "sess_cold", ...(mode === "missing-native" ? {} : { providerThreadId: "native_cold" }) },
        signal: AbortSignal.timeout(1_000), now: () => baseNow, nextEventId: () => "evt_cold",
      } as never)).rejects.toThrow();
      expect(unwatch).toHaveBeenCalledWith("sess_cold", undefined);
      expect(startSession).toHaveBeenCalledTimes(mode === "launch-error" ? 1 : 0);
    } finally { warn.mockRestore(); }
  });

  it("restores Codex event ingestion before resuming a persisted workspace thread", async () => {
    const watch = vi.fn(async () => ({ path: "/tmp/provider-events.jsonl" }));
    const submitTurn = vi.fn(async () => undefined);
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex",
      agent: "codex",
      runtime: {
        startSession: vi.fn(),
        stopSession: vi.fn(),
      },
      codexEvents: {
        healthCheck: vi.fn(async () => ({ ok: true })),
        watch,
        unwatch: vi.fn(),
        markStopped: vi.fn(),
      },
      codexControl: {
        submitTurn,
        submitApproval: vi.fn(),
        submitInput: vi.fn(),
      },
    });

    await provider.resumeTurn?.({
      principal: ownerPrincipal,
      thread: AgentThreadSummarySchema.parse({
        id: "thread_workspace_restarted_1",
        providerId: "codex",
        title: "Coding agent run",
        status: "running",
        attention: "none",
        createdAt: baseNow.toISOString(),
        updatedAt: baseNow.toISOString(),
      }),
      turn: {
        turnId: "turn_workspace_restarted_1",
        message: "Continue after the gateway restart.",
      },
      resumeState: { conversationId: "sess_workspace_restarted_1" },
      signal: AbortSignal.timeout(1_000),
      now: () => baseNow,
      nextEventId: () => "evt_workspace_restarted_1",
    });

    expect(watch).toHaveBeenCalledWith({
      principal: ownerPrincipal,
      threadId: "thread_workspace_restarted_1",
      sessionId: "sess_workspace_restarted_1",
      startAtEnd: true,
      checkpoint: true,
      resume: { turnId: "turn_workspace_restarted_1", resumeState: { conversationId: "sess_workspace_restarted_1" }, proveStopped: expect.any(Function) },
    });
    expect(watch.mock.invocationCallOrder[0]).toBeLessThan(submitTurn.mock.invocationCallOrder[0]!);
  });

  it("accepts a same-thread turn while the canonical workspace session remains running", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-coding-agent-workspace-turn-"));
    const sendInput = vi.fn(async () => ({ ok: true, session: workspaceSession() }));
    const threads = createCodingAgentThreadStore({
      homePath,
      now: () => baseNow,
      relationValidator: {
        validateCreate: async () => undefined,
        validateThread: async () => undefined,
      },
      providers: [createWorkspaceCodingAgentProvider({
        providerId: "codex",
        agent: "codex",
        runtime: {
          startSession: vi.fn(async () => ({ ok: true, status: 201, session: workspaceSession() })),
          sendInput,
          stopSession: vi.fn(async () => ({ ok: true, session: workspaceSession() })),
        },
      })],
    });
    try {
      const created = await threads.createThread(ownerPrincipal, createBody);
      expect(created.snapshot.thread.status).toBe("running");

      const accepted = await threads.acceptTurn(ownerPrincipal, created.snapshot.thread.id, {
        message: "Continue in this conversation.",
        clientRequestId: "req_workspace_turn_1",
      });
      expect(accepted.status).toBe("accepted");
      await vi.waitFor(() => expect(sendInput).toHaveBeenCalledTimes(1));
      await vi.waitFor(async () => {
        expect((await threads.getThread(ownerPrincipal, created.snapshot.thread.id)).thread.status)
          .toBe("running");
      });
      expect((await threads.listThreads(ownerPrincipal)).items).toContainEqual(
        expect.objectContaining({ id: created.snapshot.thread.id, status: "running" }),
      );
    } finally {
      await threads.shutdownTurns();
      await rm(homePath, { recursive: true, force: true });
    }
  });

  it("forwards approval and structured input decisions to the deterministic Codex control session", async () => {
    const submitApproval = vi.fn(async () => undefined);
    const submitInput = vi.fn(async () => undefined);
    const startSession = vi.fn(async () => ({ ok: true, status: 201, session: workspaceSession() }));
    const provider = createWorkspaceCodingAgentProvider({
      providerId: "codex",
      agent: "codex",
      runtime: {
        startSession,
        stopSession: vi.fn(),
      },
      codexControl: { submitApproval, submitInput },
    });
    const thread = AgentThreadSummarySchema.parse({
      id: "thread_workspace_control_1",
      providerId: "codex",
      title: "Coding agent run",
      status: "running",
      attention: "approval_required",
      createdAt: baseNow.toISOString(),
      updatedAt: baseNow.toISOString(),
    });

    await expect(provider.startThread({
      principal: ownerPrincipal,
      thread,
      request: createBody,
      now: () => baseNow,
      nextEventId: vi.fn()
        .mockReturnValueOnce("evt_workspace_control_status")
        .mockReturnValueOnce("evt_workspace_control_terminal"),
    })).resolves.toMatchObject({
      resumeState: { conversationId: "sess_workspace_control_1" },
    });
    expect(startSession).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({ approvalPolicy: "on_request" }),
    }));

    await expect(provider.submitApproval?.({
      principal: ownerPrincipal,
      thread,
      approvalId: "appr_codex_11111111111111111111111111111111",
      request: {
        decision: "approve",
        clientRequestId: "req_workspace_approval_1",
        correlationId: "corr_workspace_approval_1",
      },
      now: () => baseNow,
      nextEventId: () => "evt_workspace_approval_1",
    })).resolves.toEqual([]);
    await expect(provider.submitInput?.({
      principal: ownerPrincipal,
      thread: { ...thread, attention: "input_required" },
      inputRequestId: "req_codex_22222222222222222222222222222222",
      request: {
        answer: "Submitted structured response.",
        structuredAnswers: {
          question_codex_333333333333333333333333: ["Minimal"],
        },
        clientRequestId: "req_workspace_input_1",
        correlationId: "corr_workspace_input_1",
      },
      now: () => baseNow,
      nextEventId: () => "evt_workspace_input_1",
    })).resolves.toEqual([]);

    expect(submitApproval).toHaveBeenCalledWith({
      sessionId: "sess_workspace_control_1",
      approvalId: "appr_codex_11111111111111111111111111111111",
      decision: "approve",
      clientRequestId: "req_workspace_approval_1",
    });
    expect(submitInput).toHaveBeenCalledWith({
      sessionId: "sess_workspace_control_1",
      inputRequestId: "req_codex_22222222222222222222222222222222",
      structuredAnswers: {
        question_codex_333333333333333333333333: ["Minimal"],
      },
      clientRequestId: "req_workspace_input_1",
    });
  });

  it("advertises approval support only when the Codex control bridge is present", () => {
    const runtime = { startSession: vi.fn(), stopSession: vi.fn() };
    const codexEvents = {
      healthCheck: vi.fn(async () => ({ ok: true })),
      watch: vi.fn(),
      unwatch: vi.fn(),
      markStopped: vi.fn(),
    };

    expect(createWorkspaceCodingAgentProviderSet({
      agents: ["codex"],
      runtime,
      codexEvents,
    }).approvalsEnabled).toBe(false);
    expect(createWorkspaceCodingAgentProviderSet({
      agents: ["codex"],
      runtime,
      codexEvents,
      codexControl: {
        submitApproval: vi.fn(),
        submitInput: vi.fn(),
      },
    }).approvalsEnabled).toBe(true);
  });
});
