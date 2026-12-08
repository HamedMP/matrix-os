import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpGatewayClient } from "./clients.js";
import type { MatrixClient } from "@matrix-os/client";
import { registerRegistryTools } from "./tools-from-registry.js";
import { jsonResult, safeErrorResult } from "./errors.js";
import { createMcpProfileContext, type McpProfileContext } from "./profile-context.js";
import {
  ComputerInputSchema,
  CreateTerminalInputSchema,
  CreateTerminalTabInputSchema,
  DownloadFileInputSchema,
  GetChatInputSchema,
  ListChatsInputSchema,
  ListFilesInputSchema,
  ReadFileInputSchema,
  RunCommandInputSchema,
  SearchChatsInputSchema,
  SelectTerminalTabInputSchema,
  SendTerminalInputSchema,
  PressTerminalKeysInputSchema,
  ReadTerminalTabInputSchema,
  SendTerminalTabInputSchema,
  TerminalTabRefInputSchema,
  WaitTerminalTabInputSchema,
  LabelTerminalTabInputSchema,
  RunTerminalAgentInputSchema,
  TerminalInputSchema,
  UploadFileInputSchema,
  decodeUploadContent,
} from "./schemas.js";

export interface MatrixMcpServerOptions {
  /** Non-null scopes select a token-only server. Owner sessions also serve the hand-written tools. */
  registry?: { client: MatrixClient; scopes: readonly string[] | null };
  context?: McpProfileContext;
  profileName?: string;
  configDir?: string;
  apiOrigin?: string;
  fetch?: typeof fetch;
  /** Hosted HTTP budget; absent preserves the CLI's existing command limits. */
  maxCommandTimeoutMs?: number;
}

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const changeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

const executionAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

async function safely<T>(operation: () => Promise<T>) {
  try {
    return jsonResult(await operation());
  } catch (error: unknown) {
    return safeErrorResult(error);
  }
}

function publicComputer(computer: Awaited<ReturnType<McpProfileContext["listComputers"]>>["items"][number]) {
  return {
    runtimeSlot: computer.runtimeSlot,
    handle: computer.handle,
    label: computer.label,
    availability: computer.availability,
    kind: computer.kind,
    ...(computer.versionLabel ? { versionLabel: computer.versionLabel } : {}),
    capabilities: computer.capabilities,
  };
}

function computerResult(computer: { runtimeSlot: string; handle: string }) {
  return { runtimeSlot: computer.runtimeSlot, handle: computer.handle };
}

export function createMatrixMcpServer(options: MatrixMcpServerOptions = {}): McpServer {
  const scoped = options.registry != null && options.registry.scopes !== null;
  const server = new McpServer(
    { name: "matrix-remote-computer", version: "1.0.0" },
    {
      instructions: scoped
        ? "Use these tools to work on Matrix computers within the access token's scope."
        : "Use these tools to work on an explicitly selected Matrix computer. Call list_computers first. Use run_command for captured one-shot output and persistent terminal tools for visible long-running work. Never imply these tools disable the host's local shell.",
    },
  );
  if (options.registry && scoped) {
    registerRegistryTools(server, options.registry);
    return server;
  }
  const profileContext = options.context ?? createMcpProfileContext({
    profileName: options.profileName,
    configDir: options.configDir,
    apiOrigin: options.apiOrigin,
    fetch: options.fetch,
  });

  async function withClient<T>(computer: string, operation: (
    client: ReturnType<typeof createMcpGatewayClient>,
    selected: { runtimeSlot: string; handle: string },
  ) => Promise<T>): Promise<T> {
    const runtime = await profileContext.resolveRuntime(computer);
    return operation(
      createMcpGatewayClient(runtime, { fetch: options.fetch }),
      computerResult(runtime.computer),
    );
  }

  server.registerTool("list_computers", {
    description: "List Matrix computers available to the signed-in owner. Call this before any computer-scoped tool.",
    annotations: readOnlyAnnotations,
  }, async () => safely(async () => {
    const inventory = await profileContext.listComputers();
    return {
      ok: true,
      computers: inventory.items.map(publicComputer),
      selectedSlot: inventory.selectedSlot,
      hasMore: inventory.hasMore,
    };
  }));

  server.registerTool("run_command", {
    description: "Run a captured argv command on one explicit Matrix computer and return bounded output and exit metadata.",
    inputSchema: options.maxCommandTimeoutMs
      ? { ...RunCommandInputSchema.shape, timeoutMs: RunCommandInputSchema.shape.timeoutMs.unwrap().max(options.maxCommandTimeoutMs).optional() }
      : RunCommandInputSchema.shape,
    annotations: executionAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true,
    computer,
    ...await client.runCommand({
      command: input.command,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...((input.timeoutMs ?? options.maxCommandTimeoutMs) ? { timeoutMs: input.timeoutMs ?? options.maxCommandTimeoutMs } : {}),
    }),
  }))));

  server.registerTool("list_terminals", {
    description: "List persistent zellij terminal sessions on one explicit Matrix computer.",
    inputSchema: ComputerInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, terminals: await client.listTerminals(),
  }))));

  server.registerTool("create_terminal", {
    description: "Create a named persistent zellij terminal on one explicit Matrix computer.",
    inputSchema: CreateTerminalInputSchema.shape,
    annotations: changeAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true,
    computer,
    terminal: await client.createTerminal({ name: input.name, ...(input.cwd ? { cwd: input.cwd } : {}) }),
  }))));

  server.registerTool("list_terminal_tabs", {
    description: "List tabs in a named persistent Matrix terminal.",
    inputSchema: TerminalInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, terminal: input.terminal, tabs: await client.listTabs(input.terminal),
  }))));

  server.registerTool("create_terminal_tab", {
    description: "Create a tab in a named persistent Matrix terminal.",
    inputSchema: CreateTerminalTabInputSchema.shape,
    annotations: changeAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true,
    computer,
    terminal: input.terminal,
    tab: await client.createTab(input.terminal, {
      ...(input.name ? { name: input.name } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
    }),
  }))));

  server.registerTool("select_terminal_tab", {
    description: "Select the active tab by its stable Matrix tab ID before sending input.",
    inputSchema: SelectTerminalTabInputSchema.shape,
    annotations: changeAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => {
    await client.selectTab(input.terminal, input.tabId);
    return { ok: true, computer, terminal: input.terminal, tabId: input.tabId };
  })));

  server.registerTool("send_terminal_input", {
    description: "Send bounded input to the active tab of a persistent Matrix terminal. Include a newline to submit a shell command.",
    inputSchema: SendTerminalInputSchema.shape,
    annotations: executionAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => {
    await client.sendTerminalInput(input.terminal, input.data);
    return {
      ok: true,
      computer,
      terminal: input.terminal,
      bytes: Buffer.byteLength(input.data, "utf8"),
    };
  })));

  const tabRef = (input: { workspaceId: string; tabId: string }) => ({ workspaceId: input.workspaceId, tabId: input.tabId });

  server.registerTool("list_terminal_workspaces", {
    description: "List project terminal workspaces and their tabs (ids, names, status, exit codes) on one explicit Matrix computer.",
    inputSchema: ComputerInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, workspaces: await client.listTerminalWorkspaces(),
  }))));

  server.registerTool("get_terminal_tab", {
    description: "Show one terminal tab: live or finished, agent status (idle, working, done, blocked, error) and exit code.",
    inputSchema: TerminalTabRefInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, ...(await client.getTerminalTab(tabRef(input)) as Record<string, unknown>),
  }))));

  server.registerTool("read_terminal_tab", {
    description: "Read a terminal tab's screen plus up to `lines` lines of history as text, without attaching. lines 0 reads only the screen.",
    inputSchema: ReadTerminalTabInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, ...(await client.readTerminalTab(tabRef(input), input.lines ?? 0) as Record<string, unknown>),
  }))));

  server.registerTool("send_terminal_tab", {
    description: "Paste text into a terminal tab and press Enter. Waits for a person's unfinished draft. A conflict error means the agent is blocked on a person (read its screen; do not force past a permission prompt) or the tab finished.",
    inputSchema: SendTerminalTabInputSchema.shape,
    annotations: executionAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, ...(await client.sendTerminalTab(tabRef(input), {
      text: input.text, ...(input.force ? { force: true } : {}),
    }) as Record<string, unknown>),
  }))));

  server.registerTool("press_terminal_keys", {
    description: "Press named keys in a terminal tab: enter, esc, tab, shift+tab, backspace, space, delete, up, down, left, right, home, end, pageup, pagedown, f1-f12, ctrl+<a-z>, alt+<a-z>.",
    inputSchema: PressTerminalKeysInputSchema.shape,
    annotations: executionAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, ...(await client.pressTerminalKeys(tabRef(input), input.keys) as Record<string, unknown>),
  }))));

  server.registerTool("interrupt_terminal_tab", {
    description: "Press the stop key in a terminal tab: Esc for an agent that reports status (stops its turn), otherwise Ctrl+C. Never escalates; returns `observed`, the status or exit seen within 5 s (null if nothing changed).",
    inputSchema: TerminalTabRefInputSchema.shape,
    annotations: executionAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, ...(await client.interruptTerminalTab(tabRef(input)) as Record<string, unknown>),
  }))));

  server.registerTool("wait_terminal_tab", {
    description: "Wait until a terminal tab's agent stops working (reports idle, done, blocked or error), the program exits, or it prints `output` after the wait starts. Returns reason timeout as a check-in after at most 90 s; call again to keep waiting. Use this instead of sleeping.",
    inputSchema: WaitTerminalTabInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, ...(await client.waitTerminalTab(tabRef(input), {
      timeoutMs: input.timeoutMs ?? 30_000, ...(input.output ? { output: input.output } : {}),
    }) as Record<string, unknown>),
  }))));

  server.registerTool("list_terminal_templates", {
    description: "List agent templates (roles such as reviewer) that run_terminal_agent can start with a task.",
    inputSchema: ComputerInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, ...(await client.listTerminalTemplates() as Record<string, unknown>),
  }))));

  server.registerTool("run_terminal_agent", {
    description: "Start a program (argv) or agent template with a task in a new persistent terminal tab. The task is sent once the agent is ready; check firstMessage.sent and read the screen before resending. Give parent to make it report to and end with that tab.",
    inputSchema: RunTerminalAgentInputSchema.shape,
    annotations: executionAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => {
    const { computer: _computer, cwd, ...rest } = input;
    void _computer;
    return { ok: true, computer, ...(await client.runTerminalAgent({ ...rest, cwd: cwd && cwd !== "." ? cwd : "" }) as Record<string, unknown>) };
  })));

  server.registerTool("label_terminal_tab", {
    description: "Set or remove free-form key=value labels on a terminal tab.",
    inputSchema: LabelTerminalTabInputSchema.shape,
    annotations: changeAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, ...(await client.labelTerminalTab(tabRef(input), {
      ...(input.set ? { set: input.set } : {}), ...(input.remove ? { remove: input.remove } : {}),
    }) as Record<string, unknown>),
  }))));

  server.registerTool("list_files", {
    description: "List a bounded Matrix-home directory on one explicit Matrix computer.",
    inputSchema: ListFilesInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, path: input.path, entries: await client.listFiles(input.path),
  }))));

  server.registerTool("read_file", {
    description: "Read a UTF-8 Matrix-home file up to 256 KiB without writing to the local computer.",
    inputSchema: ReadFileInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true, computer, path: input.path, encoding: "utf8", ...await client.readFile(input.path),
  }))));

  server.registerTool("download_file", {
    description: "Return a Matrix-home file up to 1 MiB as base64 content; never writes a local path.",
    inputSchema: DownloadFileInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => {
    const downloaded = await client.downloadFile(input.path);
    return {
      ok: true,
      computer,
      path: input.path,
      filename: downloaded.filename,
      mediaType: downloaded.mediaType,
      size: downloaded.size,
      encoding: "base64",
      content: downloaded.bytes.toString("base64"),
    };
  })));

  server.registerTool("upload_file", {
    description: "Upload bounded UTF-8 or base64 content to Matrix home. Existing files require overwrite=true.",
    inputSchema: UploadFileInputSchema.shape,
    annotations: executionAnnotations,
  }, async (input) => safely(async () => {
    const validated = UploadFileInputSchema.parse(input);
    return withClient(validated.computer, async (client, computer) => {
      const uploaded = await client.uploadFile(validated.path, decodeUploadContent(validated), {
        overwrite: validated.overwrite,
        secret: validated.secret,
      });
      return { computer, ...uploaded };
    });
  }));

  server.registerTool("list_chats", {
    description: "List a bounded page of read-only Matrix chat summaries on one explicit computer.",
    inputSchema: ListChatsInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true,
    computer,
    ...await client.listChats({
      limit: input.limit,
      ...(input.lifecycle ? { lifecycle: input.lifecycle } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.cursor ? { cursor: input.cursor } : {}),
    }) as Record<string, unknown>,
  }))));

  server.registerTool("search_chats", {
    description: "Search read-only Matrix chat summaries on one explicit computer.",
    inputSchema: SearchChatsInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true,
    computer,
    ...await client.searchChats({
      query: input.query,
      limit: input.limit,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    }) as Record<string, unknown>,
  }))));

  server.registerTool("get_chat", {
    description: "Read bounded metadata and messages for one Matrix chat without changing chat state.",
    inputSchema: GetChatInputSchema.shape,
    annotations: readOnlyAnnotations,
  }, async (input) => safely(() => withClient(input.computer, async (client, computer) => ({
    ok: true,
    computer,
    ...await client.getChat({
      chatId: input.chatId,
      limit: input.limit,
      ...(input.cursor ? { cursor: input.cursor } : {}),
    }) as Record<string, unknown>,
  }))));

  if (options.registry) {
    // Registry tools beside the 25 hand-written ones, which stay as aliases for one CLI minor release (spec 2773 M1).
    registerRegistryTools(server, { ...options.registry, reserved: new Set(LEGACY_TOOL_NAMES) });
  }
  return server;
}

/** The hand-written tools of `matrix mcp serve`; registry tools never take these names. */
export const LEGACY_TOOL_NAMES = ["list_computers", "run_command", "list_terminals", "create_terminal", "list_terminal_tabs", "create_terminal_tab", "select_terminal_tab", "send_terminal_input", "list_terminal_workspaces", "get_terminal_tab", "read_terminal_tab", "send_terminal_tab", "press_terminal_keys", "interrupt_terminal_tab", "wait_terminal_tab", "list_terminal_templates", "run_terminal_agent", "label_terminal_tab", "list_files", "read_file", "download_file", "upload_file", "list_chats", "search_chats", "get_chat"] as const;
