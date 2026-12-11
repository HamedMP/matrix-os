import { describe, expect, it } from "vitest";
import {
  INVOKE_CHANNELS,
  EVENT_CHANNELS,
  type InvokeChannel,
} from "@desktop/shared/ipc-contract";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@matrix-os/contracts/notifications";
import type { CreateAgentThreadRequest } from "@matrix-os/contracts";
import { MAX_TERMINAL_CLAIMS } from "@desktop/shared/shortcuts-ipc";

describe("IPC contract", () => {
  it("does not allow the renderer to write auth profile or choose a device-auth origin", () => {
    expect(INVOKE_CHANNELS["state:set"].request.safeParse({ key: "profile", value: { platformHost: "https://attacker.example" } }).success).toBe(false);
    expect(INVOKE_CHANNELS["auth:start-device-flow"].request.safeParse({ intent: "sign-in", platformHost: "https://attacker.example" }).success).toBe(false);
  });
  it("matches the shared drive folder byte range at the IPC boundary",()=>{
    const input={scopeId:"00000000-0000-4000-8000-000000000001",organizationId:"org_example",runtimeSlot:"primary",authGeneration:1,folder:"f".repeat(798)};
    const schema=INVOKE_CHANNELS["runtime:organization-drive-upload"].request;
    expect(schema.safeParse(input).success).toBe(true);expect(schema.safeParse({...input,folder:"é".repeat(400)}).success).toBe(false);
  });

  it("accepts only sign-up and sign-in intents for Electron Desktop device auth", () => {
    const request = INVOKE_CHANNELS["auth:start-device-flow"].request;

    expect(request.parse({ intent: "sign-up" })).toEqual({ intent: "sign-up" });
    expect(request.parse({ intent: "sign-in" })).toEqual({ intent: "sign-in" });
    expect(request.safeParse({}).success).toBe(true);
    expect(request.safeParse({ intent: "other" }).success).toBe(false);
  });

  it("defines every invoke channel from the contract doc", () => {
    const expected: InvokeChannel[] = [
      "auth:start-device-flow",
      "auth:poll",
      "auth:status",
      "auth:sign-out",
      "analytics:flush-complete",
      "support:get-identity",
      "runtime:create-thread",
      "runtime:create-turn",
      "runtime:subscribe-thread-events",
      "runtime:unsubscribe-thread-events",
      "notifications:get-preferences",
      "notifications:update-preferences",
      "notifications:list-devices",
      "notifications:update-device",
      "notifications:send-test",
      "runtime:get-hermes-configuration",
      "runtime:get-hermes-environment",
      "runtime:update-hermes-configuration",
      "runtime:set-hermes-credential",
      "runtime:remove-hermes-credential",
      "runtime:submit-approval-decision",
      "runtime:submit-input-answer",
      "runtime:get-thread-snapshot",
      "runtime:browse-files",
      "runtime:search-files",
      "runtime:get-file-content",
      "runtime:save-file-content",
      "runtime:prepare-source-commit",
      "runtime:get-review-snapshot",
      "runtime:get-reviews",
      "runtime:get-summary",
      "runtime:get-project-workspace",
      "runtime:list-computers",
      "runtime:select",
      "runtime:cancel-selection",
      "state:get",
      "state:set",
      "embed:open",
      "embed:set-bounds",
      "embed:deactivate",
      "embed:suspend-all",
      "embed:reload",
      "embed:close",
      "embed:retry-auth",
      "notify",
      "badge:set",
      "shell:open-external",
      "update:check",
      "update:get-state",
      "update:install",
      "update:get-whats-new",
      "update:acknowledge-whats-new",
      "app:get-version",
      "app:get-zoom",
      "app:set-zoom",
      "window:toggle-maximize",
    ];
    for (const ch of expected) {
      expect(INVOKE_CHANNELS[ch], ch).toBeDefined();
    }
  });

  it("bounds the trusted native app version response", () => {
    const channel = INVOKE_CHANNELS["app:get-version"];

    expect(channel.request.safeParse({}).success).toBe(true);
    expect(channel.response.safeParse({ version: "1.4.0-canary.2", source: null, channel: "canary" }).success).toBe(true);
    expect(channel.response.safeParse({ version: "1.4.0", source: { commit: "a".repeat(40), ancestors: [] }, channel: "stable" }).success).toBe(true);
    expect(channel.response.safeParse({ version: "1.4.0", source: { commit: "unknown", ancestors: [] }, channel: "stable" }).success).toBe(false);
    expect(channel.response.safeParse({ version: "x".repeat(129), source: null, channel: "stable" }).success).toBe(false);
    expect(channel.response.safeParse({ version: "1.4.0", source: null }).success).toBe(false);
    expect(channel.response.safeParse({ version: "1.4.0", source: null, channel: "nightly" }).success).toBe(false);
  });

  it("exposes bounded authenticated identity fields without credentials", () => {
    const response = INVOKE_CHANNELS["auth:status"].response;

    expect(response.safeParse({
      signedIn: true,
      handle: "neo",
      userId: "user_2abcDEF",
      email: "neo@example.com",
      runtimeSlot: "primary",
      platformHost: "https://app.matrix-os.com",
      authGeneration: 1,
    }).success).toBe(true);
    expect(response.safeParse({
      signedIn: true,
      handle: "neo",
      userId: "user_2abcDEF",
      email: "neo@example.com",
      runtimeSlot: "primary",
      platformHost: "https://app.matrix-os.com",
      authGeneration: 1,
      accessToken: "must-not-cross-ipc",
    }).success).toBe(false);
    expect(response.safeParse({
      signedIn: true,
      handle: "neo",
      runtimeSlot: "primary",
      platformHost: "https://app.matrix-os.com",
      authGeneration: 1,
    }).success).toBe(false);
    expect(response.safeParse({
      signedIn: false,
      userId: "user_2abcDEF",
      email: "neo@example.com",
      runtimeSlot: "primary",
      platformHost: "https://app.matrix-os.com",
      authGeneration: 2,
    }).success).toBe(false);
    expect(response.safeParse({
      signedIn: true,
      handle: "neo",
      userId: "user_2abcDEF",
      email: "not-an-email",
      runtimeSlot: "primary",
      platformHost: "https://app.matrix-os.com",
      authGeneration: 1,
    }).success).toBe(false);
  });

  it("returns only a verified Support identity proof over IPC", () => {
    const response = INVOKE_CHANNELS["support:get-identity"].response;

    expect(response.safeParse({
      status: "verified",
      distinctId: "user_2abcDEF",
      identityHash: "ab".repeat(32),
    }).success).toBe(true);
    expect(response.safeParse({ status: "unavailable" }).success).toBe(true);
    expect(response.safeParse({
      status: "verified",
      distinctId: "user_2abcDEF",
      identityHash: "ab".repeat(32),
      signingSecret: "must-not-cross-ipc",
    }).success).toBe(false);
  });

  it("allows only privacy-safe Desktop analytics on main-to-renderer IPC", () => {
    const schema = EVENT_CHANNELS["analytics:capture"];
    expect(schema.safeParse({ name: "desktop_support_send_attempted" }).success).toBe(true);
    expect(schema.safeParse({
      name: "desktop_support_send_failed",
      failureKind: "network",
    }).success).toBe(true);
    expect(schema.safeParse({
      name: "desktop_support_send_failed",
      failureKind: "network",
      error: "private upstream error",
    }).success).toBe(false);
  });

  it("keeps the quit flush handshake payload-free", () => {
    expect(INVOKE_CHANNELS["analytics:flush-complete"].request.safeParse({}).success).toBe(true);
    expect(INVOKE_CHANNELS["analytics:flush-complete"].request.safeParse({ event: "private" }).success)
      .toBe(false);
    expect(EVENT_CHANNELS["analytics:flush-requested"].safeParse({}).success).toBe(true);
    expect(EVENT_CHANNELS["analytics:flush-requested"].safeParse({ reason: "quit" }).success)
      .toBe(false);
  });

  it("keeps Hermes setup IPC typed and credentials write-only", () => {
    const getConfiguration = INVOKE_CHANNELS["runtime:get-hermes-configuration"];
    const getEnvironment = INVOKE_CHANNELS["runtime:get-hermes-environment"];
    const updateConfiguration = INVOKE_CHANNELS["runtime:update-hermes-configuration"];
    const setCredential = INVOKE_CHANNELS["runtime:set-hermes-credential"];
    const removeCredential = INVOKE_CHANNELS["runtime:remove-hermes-credential"];
    const configuration = {
      config: { general: { model: "anthropic/claude-opus-4.6" } },
      defaults: {},
      fields: {
        "general.model": {
          type: "string",
          description: "Default model",
          category: "general",
        },
      },
      categoryOrder: ["general"],
    };
    const environment = {
      ANTHROPIC_API_KEY: {
        is_set: true,
        redacted_value: "sk-ant-...1234",
        description: "Anthropic API key",
        category: "Providers",
        is_password: true,
        tools: ["hermes"],
        advanced: false,
        channel_managed: false,
        provider: "anthropic",
        provider_label: "Anthropic",
      },
    };

    expect(getConfiguration.request.safeParse({}).success).toBe(true);
    expect(getConfiguration.response.safeParse(configuration).success).toBe(true);
    expect(getEnvironment.response.safeParse(environment).success).toBe(true);
    expect(getEnvironment.response.safeParse({
      ANTHROPIC_API_KEY: { ...environment.ANTHROPIC_API_KEY, value: "secret" },
    }).success).toBe(false);
    expect(updateConfiguration.request.safeParse({
      changes: [{ path: "general.model", value: "openai/gpt-5" }],
    }).success).toBe(true);
    expect(setCredential.request.safeParse({ key: "OPENAI_API_KEY", value: "secret" }).success).toBe(true);
    expect(setCredential.request.safeParse({
      key: "OPENAI_API_KEY",
      value: "secret",
      bearerToken: "leak",
    }).success).toBe(false);
    expect(removeCredential.request.safeParse({ key: "OPENAI_API_KEY" }).success).toBe(true);
    expect(updateConfiguration.response.safeParse({ ok: true }).success).toBe(true);
  });

  it("validates trusted desktop thread stream IPC without credential fields", () => {
    const subscribeSchema = INVOKE_CHANNELS["runtime:subscribe-thread-events"].request;
    const unsubscribeSchema = INVOKE_CHANNELS["runtime:unsubscribe-thread-events"].request;
    const eventSchema = EVENT_CHANNELS["runtime:thread-event"];
    const errorSchema = EVENT_CHANNELS["runtime:thread-stream-error"];
    const event = {
      threadId: "thread_desktop_1",
      event: {
        type: "approval.resolved",
        eventId: "evt_approval_2",
        threadId: "thread_desktop_1",
        occurredAt: "2026-07-06T00:02:00.000Z",
        approvalId: "appr_desktop_1",
        decision: "approve",
      },
    };

    expect(subscribeSchema.safeParse({ threadId: "thread_desktop_1", cursor: "evt_approval_1" }).success).toBe(true);
    expect(subscribeSchema.safeParse({ threadId: "../secret" }).success).toBe(false);
    expect(subscribeSchema.safeParse({ threadId: "thread_desktop_1", bearerToken: "secret" }).success).toBe(false);
    expect(unsubscribeSchema.safeParse({ threadId: "thread_desktop_1" }).success).toBe(true);
    expect(unsubscribeSchema.safeParse({ threadId: "thread_desktop_1", accessToken: "secret" }).success).toBe(false);
    expect(eventSchema.safeParse(event).success).toBe(true);
    expect(eventSchema.safeParse({ ...event, token: "secret" }).success).toBe(false);
    expect(eventSchema.safeParse({
      ...event,
      event: { ...event.event, providerSecret: "secret" },
    }).success).toBe(false);
    expect(errorSchema.safeParse({
      threadId: "thread_desktop_1",
      error: {
        code: "stream_unavailable",
        safeMessage: "Thread stream unavailable",
        retryable: true,
      },
    }).success).toBe(true);
    expect(errorSchema.safeParse({
      threadId: "thread_desktop_1",
      error: {
        code: "raw_provider_error",
        safeMessage: "/home/matrix/secret token failed",
        retryable: true,
      },
    }).success).toBe(false);
  });

  it("validates runtime:create-thread requests and rejects credential leakage shapes", () => {
    const request: CreateAgentThreadRequest = {
      providerId: "codex",
      prompt: "Summarize the failing checks",
      mode: "default",
      approvalPolicy: "on_request",
      sandboxMode: "workspace_write",
      clientRequestId: "req_desktop_1",
    };

    expect(INVOKE_CHANNELS["runtime:create-thread"].request.safeParse(request).success).toBe(true);
    expect(
      INVOKE_CHANNELS["runtime:create-thread"].request.safeParse({ ...request, accessToken: "secret" }).success,
    ).toBe(false);
    expect(
      INVOKE_CHANNELS["runtime:create-thread"].response.safeParse({
        ok: true,
        snapshot: {
          thread: {
            id: "thread_desktop_1",
            providerId: "codex",
            title: "Summarize the failing checks",
            status: "queued",
            attention: "none",
            createdAt: "2026-07-06T00:00:00.000Z",
            updatedAt: "2026-07-06T00:00:00.000Z",
          },
          events: {
            items: [],
            hasMore: false,
            limit: 200,
          },
        },
      }).success,
    ).toBe(true);
    expect(
      INVOKE_CHANNELS["runtime:create-thread"].response.safeParse({
        ok: false,
        error: {
          code: "thread_create_offline",
          safeMessage: "Can't reach Matrix OS. Check your connection.",
          retryable: true,
          recoveryActions: ["retry"],
        },
      }).success,
    ).toBe(true);
  });

  it("validates runtime:create-turn success and safe conflict results", () => {
    const request = {
      threadId: "thread_desktop_1",
      message: "Continue with the focused tests.",
      clientRequestId: "req_desktop_turn_1",
    };
    const channel = INVOKE_CHANNELS["runtime:create-turn"];

    expect(channel.request.safeParse(request).success).toBe(true);
    expect(channel.request.safeParse({ ...request, bearerToken: "secret" }).success).toBe(false);
    expect(channel.response.safeParse({
      ok: true,
      response: {
        threadId: "thread_desktop_1",
        turnId: "turn_desktop_1",
        status: "accepted",
        acceptedAt: "2026-07-06T00:01:00.000Z",
      },
    }).success).toBe(true);
    expect(channel.response.safeParse({
      ok: false,
      error: {
        code: "thread_busy",
        safeMessage: "This conversation is already running.",
        retryable: true,
        recoveryActions: ["retry"],
      },
    }).success).toBe(true);
    expect(channel.response.safeParse({
      ok: false,
      error: {
        code: "provider_error",
        safeMessage: "/home/matrix/secret",
        retryable: true,
      },
    }).success).toBe(false);
  });

  it("validates runtime:get-thread-snapshot requests and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:get-thread-snapshot"].request;
    const schema = INVOKE_CHANNELS["runtime:get-thread-snapshot"].response;
    const valid = {
      thread: {
        id: "thread_desktop_1",
        providerId: "codex",
        title: "Fix desktop notifications",
        status: "waiting_for_approval",
        attention: "approval_required",
        createdAt: "2026-07-06T00:00:00.000Z",
        updatedAt: "2026-07-06T00:01:00.000Z",
      },
      events: {
        items: [
          {
            type: "approval.requested",
            eventId: "evt_approval_1",
            threadId: "thread_desktop_1",
            occurredAt: "2026-07-06T00:01:00.000Z",
            approval: {
              approvalId: "appr_desktop_1",
              threadId: "thread_desktop_1",
              actionKind: "command",
              risk: "medium",
              title: "Run tests",
              safeDescription: "Run the focused desktop tests.",
              allowedDecisions: ["approve", "decline"],
              correlationId: "corr_desktop_1",
            },
          },
        ],
        hasMore: false,
        limit: 200,
      },
    };

    expect(requestSchema.safeParse({ threadId: "thread_desktop_1" }).success).toBe(true);
    expect(requestSchema.safeParse({ threadId: "../secret" }).success).toBe(false);
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, accessToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({
      ...valid,
      thread: { ...valid.thread, providerSecret: "secret" },
    }).success).toBe(false);
  });

  it("validates runtime:submit-approval-decision requests and responses", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:submit-approval-decision"].request;
    const responseSchema = INVOKE_CHANNELS["runtime:submit-approval-decision"].response;
    const request = {
      threadId: "thread_desktop_1",
      approvalId: "appr_desktop_1",
      decision: "approve",
      correlationId: "corr_desktop_1",
      clientRequestId: "req_desktop_1",
    };

    expect(requestSchema.safeParse(request).success).toBe(true);
    expect(requestSchema.safeParse({ ...request, providerToken: "secret" }).success).toBe(false);
    expect(requestSchema.safeParse({ ...request, approvalId: "../secret" }).success).toBe(false);
    expect(responseSchema.safeParse({
      thread: {
        id: "thread_desktop_1",
        providerId: "codex",
        title: "Fix desktop notifications",
        status: "running",
        attention: "none",
        createdAt: "2026-07-06T00:00:00.000Z",
        updatedAt: "2026-07-06T00:02:00.000Z",
      },
      events: {
        items: [
          {
            type: "approval.resolved",
            eventId: "evt_approval_2",
            threadId: "thread_desktop_1",
            occurredAt: "2026-07-06T00:02:00.000Z",
            approvalId: "appr_desktop_1",
            decision: "approve",
          },
        ],
        hasMore: false,
        limit: 200,
      },
    }).success).toBe(true);
  });

  it("validates runtime:submit-input-answer requests and responses", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:submit-input-answer"].request;
    const responseSchema = INVOKE_CHANNELS["runtime:submit-input-answer"].response;
    const request = {
      threadId: "thread_desktop_1",
      inputRequestId: "req_input_desktop_1",
      answer: "Run the focused desktop test.",
      correlationId: "corr_input_desktop_1",
      clientRequestId: "req_desktop_1",
    };

    expect(requestSchema.safeParse(request).success).toBe(true);
    expect(requestSchema.safeParse({
      ...request,
      answer: "Submitted structured response.",
      structuredAnswers: {
        implementation: ["Minimal"],
        confirmation: ["Yes"],
      },
    }).success).toBe(true);
    expect(requestSchema.safeParse({
      ...request,
      structuredAnswers: Object.fromEntries(
        Array.from({ length: 9 }, (_, index) => [`question_${index}`, ["answer"]]),
      ),
    }).success).toBe(false);
    expect(requestSchema.safeParse({
      ...request,
      answer: "a".repeat(32_000),
      structuredAnswers: Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [
          `question_${index}`,
          Array.from({ length: 4 }, () => "b".repeat(400)),
        ]),
      ),
    }).success).toBe(false);
    expect(requestSchema.safeParse({ ...request, providerToken: "secret" }).success).toBe(false);
    expect(requestSchema.safeParse({ ...request, inputRequestId: "../secret" }).success).toBe(false);
    expect(responseSchema.safeParse({
      thread: {
        id: "thread_desktop_1",
        providerId: "codex",
        title: "Fix desktop notifications",
        status: "running",
        attention: "none",
        createdAt: "2026-07-06T00:00:00.000Z",
        updatedAt: "2026-07-06T00:03:00.000Z",
      },
      events: {
        items: [
          {
            type: "user_input.answered",
            eventId: "evt_input_2",
            threadId: "thread_desktop_1",
            occurredAt: "2026-07-06T00:03:00.000Z",
            requestId: "req_input_desktop_1",
            correlationId: "corr_input_desktop_1",
          },
        ],
        hasMore: false,
        limit: 200,
      },
    }).success).toBe(true);
  });

  it("validates runtime:get-summary responses and rejects credential leakage shapes", () => {
    const schema = INVOKE_CHANNELS["runtime:get-summary"].response;
    const valid = {
      runtime: {
        id: "rt_primary",
        label: "Primary",
        status: "available",
      },
      capabilities: [
        {
          id: "codingAgentsRuntimeSummary",
          enabled: true,
        },
      ],
      providers: [],
      projects: {
        items: [],
        hasMore: false,
        limit: 20,
      },
      activeThreads: {
        items: [],
        hasMore: false,
        limit: 20,
      },
      terminalWorkspaces: {
        items: [],
        limit: 20,
        hasMore: false,
      },
      recentActivity: {
        items: [],
        limit: 20,
        hasMore: false,
      },
      limits: {
        maxPromptBytes: 16384,
        maxAttachmentCount: 8,
        maxTerminalInputBytes: 8192,
        maxListItems: 20,
      },
      serverTime: "2026-07-06T00:00:00.000Z",
    };

    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, accessToken: "secret" }).success).toBe(false);
  });

  it("SEC-003 validates project workspace IPC without credential or transcript fields", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:get-project-workspace"].request;
    const responseSchema = INVOKE_CHANNELS["runtime:get-project-workspace"].response;
    const valid = {
      project: {
        id: "matrix-os",
        label: "Matrix OS",
        status: "available",
        taskCount: 1,
        threadCount: 1,
        attentionCount: 0,
      },
      tasks: { items: [], hasMore: false, limit: 100 },
      projectThreads: { items: [], hasMore: false, limit: 100 },
      taskThreads: { items: [], hasMore: false, limit: 100 },
      updatedAt: "2026-07-10T12:00:00.000Z",
    };

    expect(requestSchema.safeParse({ projectId: "matrix-os" }).success).toBe(true);
    expect(requestSchema.safeParse({ projectId: "../matrix-os" }).success).toBe(false);
    expect(requestSchema.safeParse({ projectId: "matrix-os", bearerToken: "secret" }).success).toBe(false);
    expect(responseSchema.safeParse(valid).success).toBe(true);
    expect(responseSchema.safeParse({ ...valid, transcript: ["private"] }).success).toBe(false);
    expect(responseSchema.safeParse({ ...valid, accessToken: "secret" }).success).toBe(false);
  });

  it("validates notification preferences, device IDs and session scope without credential fields", () => {
    const get = INVOKE_CHANNELS["notifications:get-preferences"];
    const update = INVOKE_CHANNELS["notifications:update-preferences"];
    const test = INVOKE_CHANNELS["notifications:send-test"];
    const preferences = DEFAULT_NOTIFICATION_PREFERENCES;
    const session = { runtimeSlot: "primary", authGeneration: 1 };
    expect(get.request.safeParse(session).success).toBe(true);
    expect(get.response.safeParse(preferences).success).toBe(true);
    expect(get.response.safeParse({ ...preferences, accessToken: "secret" }).success).toBe(false);
    expect(update.request.safeParse({ ...session, preferences }).success).toBe(true);
    expect(update.request.safeParse({ ...session, preferences, bearerToken: "secret" }).success).toBe(false);
    expect(update.response.safeParse({ status: "conflict" }).success).toBe(true);
    expect(test.request.safeParse({ ...session, deviceId: "../other" }).success).toBe(false);
    expect(test.response.safeParse({ delivered: true, channel: null }).success).toBe(false);
  });

  it("validates runtime:get-reviews responses and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:get-reviews"].request;
    const schema = INVOKE_CHANNELS["runtime:get-reviews"].response;
    const valid = {
      items: [
        {
          id: "rev_desktop_1",
          projectId: "matrix-os",
          worktreeId: "wt_abc123def456",
          status: "reviewing",
          pullRequestNumber: 757,
          round: 1,
          maxRounds: 3,
          reviewer: "codex",
          implementer: "claude",
          findings: { total: 1, high: 0, medium: 1, low: 0 },
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      ],
      hasMore: false,
      limit: 50,
    };

    expect(requestSchema.safeParse({ cursor: "rev_desktop_1" }).success).toBe(true);
    expect(requestSchema.safeParse({ cursor: "../secret" }).success).toBe(false);
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, accessToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({
      ...valid,
      items: [{ ...valid.items[0], safeStatus: "Postgres failed at /home/matrix/home" }],
    }).success).toBe(false);
  });

  it("validates runtime:get-review-snapshot responses and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:get-review-snapshot"].request;
    const schema = INVOKE_CHANNELS["runtime:get-review-snapshot"].response;
    const valid = {
      review: {
        id: "rev_desktop_1",
        projectId: "matrix-os",
        worktreeId: "wt_abc123def456",
        status: "reviewing",
        pullRequestNumber: 757,
        round: 1,
        maxRounds: 3,
        reviewer: "codex",
        implementer: "claude",
        findings: { total: 1, high: 1, medium: 0, low: 0 },
        updatedAt: "2026-07-06T00:00:00.000Z",
      },
      files: {
        items: [
          {
            path: "packages/gateway/src/coding-agents/routes.ts",
            status: "modified",
            additions: 0,
            deletions: 0,
            partial: true,
            hunks: [
              {
                id: "hunk_rev_desktop_1_0_0",
                oldStart: 42,
                oldLines: 1,
                newStart: 42,
                newLines: 1,
                heading: "Finding HIGH-1",
                partial: true,
              },
            ],
            findings: [
              {
                id: "HIGH-1",
                severity: "high",
                line: 42,
                summary: "Validate ownership before returning snapshots.",
              },
            ],
          },
        ],
        hasMore: false,
        limit: 100,
      },
      partial: true,
      safeNotice: "Diff content is not available yet. Showing bounded review findings.",
      updatedAt: "2026-07-06T00:00:00.000Z",
    };

    expect(requestSchema.safeParse({ reviewId: "rev_desktop_1" }).success).toBe(true);
    expect(requestSchema.safeParse({ reviewId: "../secret" }).success).toBe(false);
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, accessToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({
      ...valid,
      files: {
        ...valid.files,
        items: [{ ...valid.files.items[0], path: "/home/matrix/private/secret.ts" }],
      },
    }).success).toBe(false);
  });

  it("validates runtime:get-file-content requests and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:get-file-content"].request;
    const schema = INVOKE_CHANNELS["runtime:get-file-content"].response;
    const valid = {
      metadata: {
        path: "packages/gateway/src/coding-agents/routes.ts",
        kind: "file",
        sizeBytes: 37,
        etag: "sha256_desktop_file",
        updatedAt: "2026-07-06T00:03:00.000Z",
      },
      content: "export const safeRoute = true;\n",
      encoding: "utf8",
      truncated: false,
      limitBytes: 65536,
    };

    expect(requestSchema.safeParse({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
    }).success).toBe(true);
    expect(requestSchema.safeParse({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "../system/config.json",
    }).success).toBe(false);
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, accessToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({
      ...valid,
      metadata: { ...valid.metadata, path: "/home/matrix/private/secret.ts" },
    }).success).toBe(false);
  });

  it("validates runtime:browse-files requests and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:browse-files"].request;
    const schema = INVOKE_CHANNELS["runtime:browse-files"].response;
    const valid = {
      directory: {
        path: "packages",
        kind: "directory",
        updatedAt: "2026-07-06T00:03:00.000Z",
      },
      entries: {
        items: [
          {
            path: "packages/gateway",
            kind: "directory",
            updatedAt: "2026-07-06T00:03:00.000Z",
          },
        ],
        hasMore: false,
        limit: 20,
      },
    };

    expect(requestSchema.safeParse({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages",
      limit: 20,
    }).success).toBe(true);
    expect(requestSchema.safeParse({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "../system/config.json",
    }).success).toBe(false);
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, accessToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({
      ...valid,
      entries: {
        ...valid.entries,
        items: [{ ...valid.entries.items[0], path: "/home/matrix/private" }],
      },
    }).success).toBe(false);
  });

  it("validates runtime:search-files requests and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:search-files"].request;
    const schema = INVOKE_CHANNELS["runtime:search-files"].response;
    const valid = {
      matches: {
        items: [
          {
            path: "packages/gateway/src/coding-agents/routes.ts",
            kind: "file",
            sizeBytes: 37,
            updatedAt: "2026-07-06T00:03:00.000Z",
          },
        ],
        hasMore: false,
        limit: 20,
      },
    };

    expect(requestSchema.safeParse({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages",
      query: "routes",
      limit: 20,
    }).success).toBe(true);
    expect(requestSchema.safeParse({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "../system/config.json",
      query: "routes",
    }).success).toBe(false);
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, accessToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({
      matches: {
        ...valid.matches,
        items: [{ ...valid.matches.items[0], path: "/home/matrix/private/secret.ts" }],
      },
    }).success).toBe(false);
  });

  it("validates runtime:save-file-content requests and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:save-file-content"].request;
    const schema = INVOKE_CHANNELS["runtime:save-file-content"].response;
    const request = {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
      content: "export const safeRoute = false;\n",
      encoding: "utf8",
      baseEtag: "sha256_desktop_file",
      clientRequestId: "req_desktop_file_save",
    };
    const response = {
      metadata: {
        path: "packages/gateway/src/coding-agents/routes.ts",
        kind: "file",
        sizeBytes: 38,
        etag: "sha256_desktop_file_next",
        updatedAt: "2026-07-06T00:04:00.000Z",
      },
      encoding: "utf8",
      writtenBytes: 38,
    };

    expect(requestSchema.safeParse(request).success).toBe(true);
    expect(requestSchema.safeParse({ ...request, accessToken: "secret" }).success).toBe(false);
    expect(requestSchema.safeParse({ ...request, path: "../system/config.json" }).success).toBe(false);
    expect(schema.safeParse(response).success).toBe(true);
    expect(schema.safeParse({ ...response, bearerToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({
      ...response,
      metadata: { ...response.metadata, path: "/home/matrix/private/secret.ts" },
    }).success).toBe(false);
  });

  it("validates runtime:prepare-source-commit requests and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:prepare-source-commit"].request;
    const schema = INVOKE_CHANNELS["runtime:prepare-source-commit"].response;
    const request = {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      message: "fix: update reviewed files",
      paths: ["packages/gateway/src/coding-agents/routes.ts"],
      clientRequestId: "req_desktop_prepare_commit",
    };
    const response = {
      status: "committed",
      commitSha: "0123456789abcdef0123456789abcdef01234567",
      branch: "feature/review-fix",
      changedFileCount: 1,
      safeMessage: "Changes were committed.",
    };

    expect(requestSchema.safeParse(request).success).toBe(true);
    expect(requestSchema.safeParse({ ...request, accessToken: "secret" }).success).toBe(false);
    expect(requestSchema.safeParse({ ...request, paths: ["../system/config.json"] }).success).toBe(false);
    expect(schema.safeParse(response).success).toBe(true);
    expect(schema.safeParse({ ...response, bearerToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({ ...response, branch: "/home/matrix/private" }).success).toBe(false);
  });

  it("validates runtime:create-source-pull-request requests and rejects credential leakage shapes", () => {
    const requestSchema = INVOKE_CHANNELS["runtime:create-source-pull-request"].request;
    const schema = INVOKE_CHANNELS["runtime:create-source-pull-request"].response;
    const request = {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      title: "fix: apply review updates for PR #758",
      body: "Review updates are ready.",
      clientRequestId: "req_desktop_create_pr",
    };
    const response = {
      status: "created",
      number: 808,
      url: "https://github.com/HamedMP/matrix-os/pull/808",
      headBranch: "feature/review-fix",
      baseBranch: "main",
      safeMessage: "Pull request is ready for review.",
    };

    expect(requestSchema.safeParse(request).success).toBe(true);
    expect(requestSchema.safeParse({ ...request, accessToken: "secret" }).success).toBe(false);
    expect(requestSchema.safeParse({ ...request, title: "" }).success).toBe(false);
    expect(schema.safeParse(response).success).toBe(true);
    expect(schema.safeParse({ ...response, bearerToken: "secret" }).success).toBe(false);
    expect(schema.safeParse({ ...response, url: "file:///home/matrix/private/secret" }).success).toBe(false);
  });

  it("validates auth:poll responses and rejects token leakage shapes", () => {
    const schema = INVOKE_CHANNELS["auth:poll"].response;
    expect(schema.safeParse({ status: "authorized", profile: { handle: "neo", userId: "u1" } }).success).toBe(true);
    expect(schema.safeParse({ status: "pending" }).success).toBe(true);
    // Strict schemas refuse extra fields so a credential can never ride along.
    expect(
      schema.safeParse({ status: "authorized", profile: { handle: "n", userId: "u" }, accessToken: "tok" }).success,
    ).toBe(false);
  });

  it("bounds runtime:select slot", () => {
    const schema = INVOKE_CHANNELS["runtime:select"].request;
    expect(schema.safeParse({ slot: "primary" }).success).toBe(true);
    expect(schema.safeParse({ slot: "primary", selectionId: "e37b53c6-2232-4c12-8d21-e4b45cdba403" }).success).toBe(true);
    expect(schema.safeParse({ slot: "primary", selectionId: "unbounded" }).success).toBe(false);
    expect(schema.safeParse({ slot: "" }).success).toBe(false);
    expect(schema.safeParse({ slot: "x".repeat(65) }).success).toBe(false);
    expect(schema.safeParse({ slot: "../private" }).success).toBe(false);
    expect(schema.safeParse({ slot: "review computer" }).success).toBe(false);
    expect(schema.safeParse({}).success).toBe(false);
  });

  it("returns only bounded safe computer summaries", () => {
    const request = INVOKE_CHANNELS["runtime:list-computers"].request;
    const response = INVOKE_CHANNELS["runtime:list-computers"].response;
    expect(request.safeParse({}).success).toBe(true);
    expect(request.safeParse({ accessToken: "secret" }).success).toBe(false);
    expect(response.safeParse({
      items: [{
        handle: "operator",
        runtimeSlot: "primary",
        label: "Main Computer",
        availability: "available",
        kind: "customer",
        gatewayPath: "/vm/operator",
        capabilities: [],
      }],
      selectedSlot: "primary",
      hasMore: false,
      limit: 20,
    }).success).toBe(true);
    expect(response.safeParse({
      items: [{
        handle: "operator",
        runtimeSlot: "primary",
        label: "Main Computer",
        availability: "available",
        kind: "customer",
        gatewayPath: "/vm/operator",
        capabilities: [],
        accessToken: "secret",
      }],
      selectedSlot: "primary",
      hasMore: false,
      limit: 20,
    }).success).toBe(false);
  });

  it("bounds legacy notification copy and fences it to the originating session", () => {
    const schema = INVOKE_CHANNELS.notify.request;
    const input = { threadId: "thread-1000-1", title: "Done", body: "ok", kind: "done", session: { runtimeSlot: "primary", authGeneration: 1 } };
    expect(schema.safeParse(input).success).toBe(true);
    expect(schema.safeParse({ ...input, title: "x".repeat(81) }).success).toBe(false);
    expect(schema.safeParse({ ...input, body: "y".repeat(201) }).success).toBe(false);
    expect(schema.safeParse({ ...input, kind: "weird" }).success).toBe(false);
    expect(schema.safeParse({ ...input, session: undefined }).success).toBe(false);
  });

  it("bounds embed bounds rects", () => {
    const schema = INVOKE_CHANNELS["embed:set-bounds"].request;
    expect(
      schema.safeParse({ embedId: "e1", bounds: { x: 0, y: 38, width: 800, height: 600 } }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ embedId: "e1", bounds: { x: 0, y: 0, width: 99999, height: 1 } }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ embedId: "e1", bounds: { x: 0.5, y: 0, width: 10, height: 10 } }).success,
    ).toBe(false);
  });

  it("bounds embed reload identifiers", () => {
    const schema = INVOKE_CHANNELS["embed:reload"].request;

    expect(schema.safeParse({ embedId: "embed-1" }).success).toBe(true);
    expect(schema.safeParse({ embedId: "" }).success).toBe(false);
    expect(schema.safeParse({ embedId: "x".repeat(65) }).success).toBe(false);
    expect(schema.safeParse({ embedId: "embed-1", extra: true }).success).toBe(false);
  });

  it("requires embed:open to return the initial embed state", () => {
    const schema = INVOKE_CHANNELS["embed:open"].response;
    expect(schema.safeParse({ embedId: "e1", state: "loading" }).success).toBe(true);
    expect(schema.safeParse({ embedId: "e1" }).success).toBe(false);
    expect(schema.safeParse({ embedId: "e1", state: "auth-required", token: "secret" }).success).toBe(false);
  });

  it("bounds retained embed frames to local JPEG data URLs", () => {
    const schema = INVOKE_CHANNELS["embed:deactivate"].response;
    expect(schema.safeParse({
      ok: true,
      snapshotDataUrl: "data:image/jpeg;base64,c25hcHNob3Q=",
    }).success).toBe(true);
    expect(schema.safeParse({ ok: true, snapshotDataUrl: "https://example.com/private.png" }).success).toBe(false);
    expect(schema.safeParse({ ok: false, snapshotDataUrl: null }).success).toBe(true);
  });

  it("requires kind-specific embed:open payloads", () => {
    const schema = INVOKE_CHANNELS["embed:open"].request;
    const bounds = { x: 0, y: 38, width: 800, height: 600 };

    expect(schema.safeParse({ kind: "hosted-shell", bounds }).success).toBe(true);
    expect(schema.safeParse({ kind: "code-editor", bounds }).success).toBe(true);
    expect(schema.safeParse({ kind: "app", slug: "notes", bounds }).success).toBe(true);
    expect(schema.safeParse({ kind: "browser", url: "http://127.0.0.1:3000/", bounds }).success).toBe(true);
    expect(schema.safeParse({ kind: "app", bounds }).success).toBe(false);
    expect(schema.safeParse({ kind: "browser", bounds }).success).toBe(false);
    expect(schema.safeParse({ kind: "hosted-shell", url: "http://127.0.0.1:3000/", bounds }).success).toBe(false);
    expect(schema.safeParse({ kind: "code-editor", url: "https://evil.test", bounds }).success).toBe(false);
    expect(schema.safeParse({ kind: "browser", slug: "notes", url: "http://127.0.0.1:3000/", bounds }).success).toBe(false);
  });

  it("caps state:set values at 64KB and only allows known keys", () => {
    const schema = INVOKE_CHANNELS["state:set"].request;
    expect(schema.safeParse({ key: "appearance", value: { theme: "dark" } }).success).toBe(true);
    expect(schema.safeParse({ key: "desktopShell", value: { mode: "canvas" } }).success).toBe(true);
    expect(schema.safeParse({ key: "terminalAppearance", value: { mode: "dark" } }).success).toBe(true);
    expect(schema.safeParse({ key: "terminalAppearance", value: { appThemeId: "matrix" } }).success).toBe(true);
    expect(schema.safeParse({
      key: "projectViews",
      value: {
        runtimeScope: "operator|https://platform.test|primary",
        views: {
          "matrix-os": { view: "chats", selectedThreadId: "thread_plan", touchedAt: 1_750_000_000_000 },
        },
      },
    }).success).toBe(true);
    expect(schema.safeParse({ key: "nope", value: 1 }).success).toBe(false);
    const big = { blob: "x".repeat(70_000) };
    expect(schema.safeParse({ key: "panelLayouts", value: big }).success).toBe(false);
  });

  it("only allows https urls on shell:open-external", () => {
    const schema = INVOKE_CHANNELS["shell:open-external"].request;
    expect(schema.safeParse({ url: "https://matrix-os.com" }).success).toBe(true);
    expect(schema.safeParse({ url: "http://matrix-os.com" }).success).toBe(false);
    expect(schema.safeParse({ url: "file:///etc/passwd" }).success).toBe(false);
    expect(schema.safeParse({ url: "javascript:alert(1)" }).success).toBe(false);
  });

  it("bounds the app zoom factor between 0.5 and 2.0", () => {
    const setRequest = INVOKE_CHANNELS["app:set-zoom"].request;
    const setResponse = INVOKE_CHANNELS["app:set-zoom"].response;
    const getRequest = INVOKE_CHANNELS["app:get-zoom"].request;
    const getResponse = INVOKE_CHANNELS["app:get-zoom"].response;

    expect(getRequest.safeParse({}).success).toBe(true);
    expect(getRequest.safeParse({ token: "secret" }).success).toBe(false);
    for (const factor of [0.5, 1, 1.3, 2]) {
      expect(setRequest.safeParse({ factor }).success).toBe(true);
      expect(setResponse.safeParse({ factor }).success).toBe(true);
      expect(getResponse.safeParse({ factor }).success).toBe(true);
      expect(EVENT_CHANNELS["app:zoom-changed"].safeParse({ factor }).success).toBe(true);
    }
    for (const factor of [0.4, 0, 2.1, Number.NaN, "1.5"]) {
      expect(setRequest.safeParse({ factor }).success).toBe(false);
      expect(EVENT_CHANNELS["app:zoom-changed"].safeParse({ factor }).success).toBe(false);
    }
    expect(setRequest.safeParse({}).success).toBe(false);
    expect(setRequest.safeParse({ factor: 1, accessToken: "secret" }).success).toBe(false);
    expect(setResponse.safeParse({}).success).toBe(false);
  });

  it("defines event channels with schemas", () => {
    for (const ch of [
      "auth:changed",
      "runtime:changed",
      "embed:state",
      "notification:clicked",
      "update:available",
      "update:ready",
      "update:manual-check-requested",
      "update:state-changed",
      "window:focus-changed",
    ] as const) {
      expect(EVENT_CHANNELS[ch], ch).toBeDefined();
    }
    expect(
      EVENT_CHANNELS["embed:state"].safeParse({ embedId: "e", state: "auth-required" }).success,
    ).toBe(true);
    expect(EVENT_CHANNELS["embed:state"].safeParse({ embedId: "e", state: "??" }).success).toBe(false);
    // Registry actions arrive as shortcut:action; the legacy menu channels are gone.
    expect("menu:navigate" in EVENT_CHANNELS).toBe(false);
    expect("menu:action" in EVENT_CHANNELS).toBe(false);
    expect(EVENT_CHANNELS["update:manual-check-requested"].safeParse({}).success).toBe(true);
    expect(
      EVENT_CHANNELS["update:manual-check-requested"].safeParse({ source: "untrusted" }).success,
    ).toBe(false);
  });

  it("bounds desktop update state and changelog payloads", () => {
    const release = {
      version: "1.2.3",
      releaseDate: "2026-08-11T09:00:00.000Z",
      notes: "## Fixed\n\n- Terminal focus",
    };
    const state = {
      status: "ready",
      version: "1.2.3",
      progress: 100,
      release,
    };

    expect(INVOKE_CHANNELS["update:get-state"].response.safeParse(state).success).toBe(true);
    expect(
      INVOKE_CHANNELS["update:acknowledge-whats-new"].request.safeParse({
        version: "1.2.3-beta.1+arm64.7",
      }).success,
    ).toBe(true);
    expect(EVENT_CHANNELS["update:state-changed"].safeParse(state).success).toBe(true);
    expect(
      EVENT_CHANNELS["update:state-changed"].safeParse({
        status: "ready",
        version: "1.2.3",
        progress: 100,
      }).success,
    ).toBe(false);
    expect(
      EVENT_CHANNELS["update:state-changed"].safeParse(state).success,
    ).toBe(true);
    expect(
      EVENT_CHANNELS["update:state-changed"].safeParse({
        ...state,
        release: { ...release, version: "1.2.4" },
      }).success,
    ).toBe(false);
    expect(
      EVENT_CHANNELS["update:state-changed"].safeParse({
        ...state,
        status: "downloading",
        release,
      }).success,
    ).toBe(false);
    expect(
      INVOKE_CHANNELS["update:get-whats-new"].response.safeParse({
        release,
        shouldOpen: true,
      }).success,
    ).toBe(true);
    expect(
      INVOKE_CHANNELS["update:get-whats-new"].response.safeParse({
        release: { ...release, notes: "x".repeat(40_000) },
        shouldOpen: true,
      }).success,
    ).toBe(false);
    expect(
      INVOKE_CHANNELS["update:acknowledge-whats-new"].request.safeParse({
        version: "../../private",
      }).success,
    ).toBe(false);
  });
  it("bounds the keyboard shortcut channels", () => {
    const set = INVOKE_CHANNELS["shortcuts:set"].request;
    const valid = { overrides: { version: 1, overrides: { "app.close": ["Cmd+Shift+W"] } } };
    expect(set.safeParse(valid).success).toBe(true);
    expect(set.safeParse({ ...valid, extra: true }).success).toBe(false);
    expect(set.safeParse({ overrides: { ...valid.overrides, extra: true } }).success).toBe(false);
    expect(set.safeParse({ overrides: { version: 1, overrides: { "app.close": ["x".repeat(41)] } } }).success).toBe(false);
    expect(INVOKE_CHANNELS["shortcuts:get"].request.safeParse({ extra: true }).success).toBe(false);
    expect(INVOKE_CHANNELS["shortcuts:set-recording"].request.safeParse({ recording: "yes" }).success).toBe(false);
    const claims = INVOKE_CHANNELS["shortcuts:set-terminal-claims"].request;
    expect(claims.safeParse({ bindings: ["Ctrl+Shift+Left", "Cmd+Shift+Enter"] }).success).toBe(true);
    expect(claims.safeParse({ bindings: [] }).success).toBe(true);
    expect(claims.safeParse({ bindings: ["Ctrl+Shift+ArrowLeft"] }).success).toBe(false);
    expect(claims.safeParse({ bindings: ["Shift+Ctrl+Left"] }).success).toBe(false);
    expect(claims.safeParse({ bindings: ["x".repeat(41)] }).success).toBe(false);
    expect(claims.safeParse({ bindings: Array.from({ length: MAX_TERMINAL_CLAIMS + 1 }, () => "Ctrl+Shift+Left") }).success)
      .toBe(false);
    expect(claims.safeParse({ bindings: ["Ctrl+Shift+Left"], extra: true }).success).toBe(false);
    expect(claims.safeParse({}).success).toBe(false);
    expect(EVENT_CHANNELS["shortcut:action"].safeParse({ id: "app.next" }).success).toBe(true);
    expect(EVENT_CHANNELS["shortcut:action"].safeParse({ id: "app.unknown" }).success).toBe(false);
    // A hold action's key-up is the same event with phase "up"; no phase means the press.
    expect(EVENT_CHANNELS["shortcut:action"].safeParse({ id: "voice.talk", phase: "up" }).success).toBe(true);
    expect(EVENT_CHANNELS["shortcut:action"].safeParse({ id: "voice.talk", phase: "down" }).success).toBe(true);
    expect(EVENT_CHANNELS["shortcut:action"].safeParse({ id: "voice.talk", phase: "held" }).success).toBe(false);
    expect(EVENT_CHANNELS["shortcuts:changed"].safeParse({
      platform: "mac",
      overrides: { version: 1, overrides: {} },
      effective: { "app.next": ["Ctrl+Tab"] },
    }).success).toBe(false);
  });

  it("keeps keyboard shortcut overrides out of the generic saved-state channels", () => {
    expect(INVOKE_CHANNELS["state:get"].request.safeParse({ key: "keyboardShortcuts" }).success).toBe(false);
    expect(INVOKE_CHANNELS["state:set"].request.safeParse({ key: "keyboardShortcuts", value: { version: 1, overrides: {} } }).success).toBe(false);
  });
});
