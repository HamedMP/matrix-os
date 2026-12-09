import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normalizeAgentBridgeEvents,
  registerAgentBridges,
  resolveAgentBridgeCommand,
  tryRegisterAgentBridges,
} from "../../packages/gateway/src/shell/agent-session-bridges.js";
import {
  ingestAgentBridgePayload,
  programStatusForHook,
  withBridgeFileLock,
} from "../../packages/gateway/src/shell/agent-session-bridge-cli.js";
import { AgentSessionStateStore } from "../../packages/gateway/src/shell/agent-session-state.js";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "matrix-agent-bridges-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("agent session bridge adapters", () => {
  it("recognizes a manually started Codex session before its first prompt", () => {
    expect(normalizeAgentBridgeEvents({
      agent: "codex",
      eventName: "SessionStart",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:00.000Z",
      payload: { source: "startup", model: "gpt-5.4", reasoning_effort: "high" },
    })).toEqual([expect.objectContaining({
      type: "session-started",
      agent: "codex",
      sessionName: "calm-otter",
      model: "gpt-5.4",
      strength: "high",
    })]);
  });

  it("normalizes Claude lifecycle, permission, subtitle, and tool events", () => {
    expect(normalizeAgentBridgeEvents({
      agent: "claude",
      eventName: "SessionStart",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T09:59:59.000Z",
      payload: { model: "claude-sonnet-4-6" },
    })).toEqual([expect.objectContaining({
      model: "claude-sonnet-4-6",
    })]);

    expect(normalizeAgentBridgeEvents({
      agent: "claude",
      eventName: "UserPromptSubmit",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:00.000Z",
      payload: { prompt: "Refactor the terminal sidebar. Keep the layout stable." },
    })).toEqual([expect.objectContaining({
      type: "turn-started",
      agent: "claude",
      subtitle: "Refactor the terminal sidebar.",
    })]);

    expect(normalizeAgentBridgeEvents({
      agent: "claude",
      eventName: "PermissionRequest",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:01.000Z",
      payload: {},
    })).toEqual([expect.objectContaining({
      type: "attention-requested",
      action: "Requested approval",
    })]);

    expect(normalizeAgentBridgeEvents({
      agent: "claude",
      eventName: "PostToolUse",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:02.000Z",
      payload: { tool_name: "Edit", tool_input: { file_path: "/repo/TerminalSidebarItems.tsx", old_string: "secret" } },
    })).toEqual([expect.objectContaining({
      type: "action-updated",
      action: "Edited TerminalSidebarItems.tsx",
    })]);
  });

  it("normalizes Codex hooks without retaining prompts or tool arguments", () => {
    const events = normalizeAgentBridgeEvents({
      agent: "codex",
      eventName: "Stop",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:02.000Z",
      payload: {
        last_assistant_message: "Implemented the session metadata. Additional private details follow.",
        tool_input: { command: "cat ~/.ssh/id_rsa" },
      },
    });

    expect(events).toEqual([expect.objectContaining({
      type: "turn-completed",
      agent: "codex",
      subtitle: "Implemented the session metadata.",
    })]);
    expect(JSON.stringify(events)).not.toContain("id_rsa");
  });

  it("normalizes OpenCode plugin events", () => {
    expect(normalizeAgentBridgeEvents({
      agent: "opencode",
      eventName: "message.updated",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T09:59:59.000Z",
      payload: { properties: { info: { providerID: "openai", modelID: "gpt-5.4", variant: "high" } } },
    })).toEqual([expect.objectContaining({
      type: "metadata-updated",
      model: "openai/gpt-5.4",
      strength: "high",
    })]);

    expect(normalizeAgentBridgeEvents({
      agent: "opencode",
      eventName: "session.status",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:00.000Z",
      payload: { properties: { status: { type: "busy" } } },
    })).toEqual([expect.objectContaining({ type: "turn-started", agent: "opencode" })]);

    expect(normalizeAgentBridgeEvents({
      agent: "opencode",
      eventName: "permission.asked",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:01.000Z",
      payload: {},
    })).toEqual([expect.objectContaining({ type: "attention-requested" })]);

    expect(normalizeAgentBridgeEvents({
      agent: "opencode",
      eventName: "permission.replied",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:02.000Z",
      payload: {},
    })).toEqual([expect.objectContaining({ type: "turn-started" })]);

    expect(normalizeAgentBridgeEvents({
      agent: "opencode",
      eventName: "session.idle",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:03.000Z",
      payload: {},
    })).toEqual([expect.objectContaining({ type: "turn-completed" })]);
  });

  it("normalizes Pi extension events", () => {
    expect(normalizeAgentBridgeEvents({
      agent: "pi",
      eventName: "before_agent_start",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:00.000Z",
      payload: {
        prompt: "Improve the terminal session cards.",
        model: { provider: "anthropic", id: "claude-sonnet-4-6" },
        strength: "xhigh",
      },
    })).toEqual([expect.objectContaining({
      type: "turn-started",
      agent: "pi",
      subtitle: "Improve the terminal session cards.",
      model: "anthropic/claude-sonnet-4-6",
      strength: "xhigh",
    })]);

    expect(normalizeAgentBridgeEvents({
      agent: "pi",
      eventName: "agent_end",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:02.000Z",
      payload: { summary: "Finished the terminal card redesign." },
    })).toEqual([expect.objectContaining({ type: "turn-completed" })]);
  });
});

describe("agent session bridge registration", () => {
  it("keeps gateway startup alive when bridge command resolution throws synchronously", async () => {
    const register = vi.fn();
    const warn = vi.fn();

    await expect(tryRegisterAgentBridges({
      homePath: "/owner/home",
      resolveCommand: () => {
        throw new Error("tsx is unavailable");
      },
      register,
      warn,
    })).resolves.toBeNull();

    expect(register).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[gateway] Agent session bridge registration skipped:",
      "Error",
    );
  });

  it("uses the source bridge CLI during local development", () => {
    expect(resolveAgentBridgeCommand({
      environment: { NODE_ENV: "development" },
      execPath: "/opt/node/bin/node",
      sourceCliPath: "/workspace/packages/gateway/src/shell/agent-session-bridge-cli.ts",
      tsxLoaderPath: "/workspace/node_modules/tsx/dist/loader.mjs",
    })).toBe(
      "/opt/node/bin/node --import=/workspace/node_modules/tsx/dist/loader.mjs "
      + "/workspace/packages/gateway/src/shell/agent-session-bridge-cli.ts",
    );
  });

  it("uses the installed bridge wrapper in production", () => {
    expect(resolveAgentBridgeCommand({
      environment: { NODE_ENV: "production" },
    })).toBe("/opt/matrix/bin/matrix-agent-bridge");
  });

  it("registers all providers additively, privately, and idempotently", async () => {
    const root = await tempRoot();
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(join(root, ".claude", "settings.json"), JSON.stringify({
      theme: "dark",
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "/user/policy.sh" }] }],
      },
    }));
    await mkdir(join(root, ".codex"), { recursive: true });
    await writeFile(join(root, ".codex", "hooks.json"), JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "/user/start.sh" }] }],
      },
    }));
    await mkdir(join(root, ".config", "opencode", "plugins"), { recursive: true });
    await writeFile(join(root, ".config", "opencode", "plugins", "user-plugin.js"), "export const UserPlugin = () => ({});\n");
    await mkdir(join(root, ".pi", "agent", "extensions"), { recursive: true });
    await writeFile(join(root, ".pi", "agent", "extensions", "user-extension.ts"), "export default () => {};\n");

    const command = "/opt/node/bin/node --import=/workspace/tsx /workspace/bridge.ts";
    await registerAgentBridges({ homePath: root, command });
    await registerAgentBridges({ homePath: root, command });

    const claude = JSON.parse(await readFile(join(root, ".claude", "settings.json"), "utf8"));
    expect(claude.theme).toBe("dark");
    expect(claude.hooks.PreToolUse).toContainEqual(expect.objectContaining({ matcher: "Bash" }));
    expect(claude.hooks.Stop.filter((entry: unknown) => JSON.stringify(entry).includes(command))).toHaveLength(1);

    const codex = JSON.parse(await readFile(join(root, ".codex", "hooks.json"), "utf8"));
    expect(codex.hooks.SessionStart).toContainEqual(expect.objectContaining({
      hooks: [expect.objectContaining({ command: "/user/start.sh" })],
    }));
    expect(codex.hooks.Stop.filter((entry: unknown) => JSON.stringify(entry).includes(command))).toHaveLength(1);
    expect(codex.hooks.SessionStart.filter((entry: unknown) => JSON.stringify(entry).includes(command))).toHaveLength(1);
    const codexBridgeConfig = JSON.stringify(codex.hooks);
    expect(codexBridgeConfig).not.toContain('"async":true');
    expect(codex.hooks).not.toHaveProperty("PostToolUseFailure");
    expect(codex.hooks).not.toHaveProperty("SessionEnd");

    await expect(readFile(join(root, ".config", "opencode", "plugins", "user-plugin.js"), "utf8"))
      .resolves.toContain("UserPlugin");
    await expect(readFile(join(root, ".pi", "agent", "extensions", "user-extension.ts"), "utf8"))
      .resolves.toContain("export default");

    const opencodeBridge = join(root, ".config", "opencode", "plugins", "matrix-session-metadata.js");
    const piBridge = join(root, ".pi", "agent", "extensions", "matrix-session-metadata.ts");
    const opencodeSource = await readFile(opencodeBridge, "utf8");
    const piSource = await readFile(piBridge, "utf8");
    expect(opencodeSource).toContain(command);
    expect(opencodeSource).toContain('spawn("/bin/sh", [');
    expect(opencodeSource).toContain('\'exec \' + command + \' "$@"\'');
    expect(opencodeSource).not.toContain("spawn(command,");
    expect(opencodeSource).toContain('event.type !== "tool.execute.after"');
    expect(piSource).toContain(command);
    expect(piSource).toContain('spawn("/bin/sh", [');
    expect(piSource).not.toContain("spawn(command,");
    expect(piSource).not.toContain('"agent_start",');
    expect(piSource).toContain("ctx.model");
    expect(piSource).toContain("pi.getThinkingLevel()");
    expect(piSource).toContain('"model_select"');
    expect(piSource).toContain('"thinking_level_select"');
    await expect(readFile(opencodeBridge, "utf8")).resolves.toContain(
      'Buffer.byteLength(encoded, "utf8") <= 65536',
    );
    await expect(readFile(opencodeBridge, "utf8")).resolves.not.toContain(".slice(0, 65536)");
    expect((await stat(opencodeBridge)).mode & 0o777).toBe(0o600);
    expect((await stat(piBridge)).mode & 0o777).toBe(0o600);
  });

  it("preserves malformed provider configuration while registering the other bridges", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const root = await tempRoot();
    await mkdir(join(root, ".claude"), { recursive: true });
    const settingsPath = join(root, ".claude", "settings.json");
    await writeFile(settingsPath, "{ user config is malformed");

    await expect(registerAgentBridges({ homePath: root })).resolves.toEqual({
      registered: ["codex", "opencode", "pi", "antigravity"],
      failed: ["claude"],
    });
    expect(warn).toHaveBeenCalledWith(
      "[shell] failed to register claude agent session bridge",
      { error: "SyntaxError" },
    );
    await expect(readFile(settingsPath, "utf8")).resolves.toBe("{ user config is malformed");
    await expect(readFile(join(root, ".codex", "hooks.json"), "utf8")).resolves.toContain(
      "matrix-agent-bridge codex Stop",
    );
    await expect(readFile(join(root, ".config", "opencode", "plugins", "matrix-session-metadata.js"), "utf8"))
      .resolves.toContain("matrix-agent-bridge");
    await expect(readFile(join(root, ".pi", "agent", "extensions", "matrix-session-metadata.ts"), "utf8"))
      .resolves.toContain("matrix-agent-bridge");
  });
});

describe("agent session bridge ingestion", () => {
  it("recovers a stale regular-file lock left by a crashed bridge", async () => {
    const root = await tempRoot();
    const directory = join(root, "system", "agent-sessions");
    const lockPath = join(directory, ".bridge.lock");
    await mkdir(directory, { recursive: true });
    await writeFile(lockPath, "stale", { mode: 0o600 });
    const staleAt = new Date(Date.now() - 60_000);
    await utimes(lockPath, staleAt, staleAt);

    await expect(withBridgeFileLock(root, async () => "recovered")).resolves.toBe("recovered");
    await expect(readFile(lockPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("uses the zellij shell name and persists only normalized metadata", async () => {
    const root = await tempRoot();
    const store = new AgentSessionStateStore({ homePath: root });

    await ingestAgentBridgePayload({
      agent: "codex",
      eventName: "PostToolUse",
      sessionName: "calm-otter",
      occurredAt: "2026-07-18T10:00:02.000Z",
      payload: {
        tool_name: "Edit",
        tool_input: { file_path: "/repo/registry.ts", old_string: "private prompt fragment" },
      },
      store,
    });

    await expect(store.get("calm-otter")).resolves.toMatchObject({
      agent: "codex",
      lastAction: "Edited registry.ts",
    });
    const snapshot = await readFile(join(root, "system", "agent-sessions", "calm-otter.json"), "utf8");
    expect(snapshot).not.toContain("private prompt fragment");
  });

  // Fault detected: in a canonical workspace every tab shares one zellij session,
  // so only the pane identity can say which tab's agent needs the person.
  it("records hook status for the exact pane that ran the agent", async () => {
    const root = await tempRoot();
    const store = new AgentSessionStateStore({ homePath: root });
    const sessionName = `matrix-w-${"c".repeat(32)}`;
    await ingestAgentBridgePayload({
      agent: "claude", eventName: "PermissionRequest", sessionName,
      occurredAt: "2026-11-11T10:00:00.000Z", payload: {}, store, paneId: "12", homePath: root,
    });
    const status = JSON.parse(await readFile(
      join(root, "system", "terminal-status", sessionName, "terminal_12.json"), "utf8",
    ));
    expect(status).toMatchObject({ version: 1, status: "blocked", source: "hook" });

    await ingestAgentBridgePayload({
      agent: "claude", eventName: "Stop", sessionName,
      occurredAt: "2026-11-11T10:00:05.000Z", payload: {}, store, paneId: "12", homePath: root,
    });
    expect(JSON.parse(await readFile(
      join(root, "system", "terminal-status", sessionName, "terminal_12.json"), "utf8",
    ))).toMatchObject({ status: "done" });
  });

  it("writes no pane status for legacy named sessions or invalid pane ids", async () => {
    const root = await tempRoot();
    const store = new AgentSessionStateStore({ homePath: root });
    await ingestAgentBridgePayload({
      agent: "claude", eventName: "Stop", sessionName: "calm-otter",
      occurredAt: "2026-11-11T10:00:00.000Z", payload: {}, store, paneId: "12", homePath: root,
    });
    await ingestAgentBridgePayload({
      agent: "claude", eventName: "Stop", sessionName: `matrix-w-${"c".repeat(32)}`,
      occurredAt: "2026-11-11T10:00:00.000Z", payload: {}, store, paneId: "../1", homePath: root,
    });
    await expect(readFile(join(root, "system", "terminal-status"), "utf8")).rejects.toThrow();
  });

  it("records hook status under a customer VPS's physical session name", async () => {
    const root = await tempRoot();
    const store = new AgentSessionStateStore({ homePath: root });
    const sessionName = `matrix-rt_${"d".repeat(32)}`;
    await ingestAgentBridgePayload({
      agent: "codex", eventName: "UserPromptSubmit", sessionName,
      occurredAt: "2026-11-12T10:00:00.000Z", payload: {}, store, paneId: "3", homePath: root,
    });
    expect(JSON.parse(await readFile(join(root, "system", "terminal-status", sessionName, "terminal_3.json"), "utf8")))
      .toMatchObject({ status: "working", source: "hook" });
  });
});

it("installs agy hooks alongside owner settings and preserves a disabled group on reinstall", async () => {
  const homePath = await tempRoot();
  const folder = join(homePath, ".gemini", "config");
  await mkdir(folder, { recursive: true });
  const path = join(folder, "hooks.json");
  const owner = { Stop: [{ type: "command", command: "./finish" }] };
  await writeFile(path, JSON.stringify({ owner }));
  await registerAgentBridges({ homePath });
  const config = JSON.parse(await readFile(path, "utf8"));
  expect(config.owner).toEqual(owner);
  expect(config["matrix-session"].Stop[0].command).toMatch(/antigravity Stop$/);
  expect(config["matrix-session"].PreToolUse[0].matcher).toBe("ask_question");
  config["matrix-session"].enabled = false;
  await writeFile(path, JSON.stringify(config));
  await registerAgentBridges({ homePath });
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(config);
});

it("reports agy questions and idle turns through herdr without treating background tasks or errors as completion", () => {
  const osc = (event: string, payload: Record<string, unknown>) => programStatusForHook("antigravity", event, payload, { HC_TERMINAL_ID: "t1" });
  expect(osc("PreInvocation", {})).toContain("working");
  expect(osc("PreToolUse", { toolCall: { name: "ask_question" } })).toContain("question");
  expect(osc("PreToolUse", { toolCall: { name: "edit_file" } })).toBeNull();
  expect(osc("Stop", { fullyIdle: false })).toBeNull();
  expect(osc("Stop", { fullyIdle: true, terminationReason: "ERROR" })).toContain("error");
  expect(osc("Stop", { fullyIdle: true, terminationReason: "NO_TOOL_CALL" })).toContain("done");
});
