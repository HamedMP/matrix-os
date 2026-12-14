import { defineCommand } from "citty";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMatrixMcpServer } from "../../mcp/server.js";
import { runRemoteMcpBridge } from "../../mcp/remote-bridge.js";
import { clearRemoteMcpTokens, loginRemoteMcp, trustedUrl } from "../../mcp/remote-oauth.js";
import { openBrowser } from "../../auth/oauth.js";
import { resolveCliProfile } from "../profiles.js";
import { cliApiClient, cliApiConnection } from "../api-client.js";
import { formatCliSuccess } from "../output.js";
import { reportApiFailure } from "./api.js";

const profileArg = {
  type: "string" as const,
  required: false as const,
  description: "Matrix CLI profile to use (default: active profile)",
};

/** The hosted Matrix Core MCP resource for a profile: `<platform>/mcp` unless overridden. */
async function remoteTarget(args: { profile?: unknown; url?: unknown }) {
  const profile = await resolveCliProfile({ profile: args.profile });
  const resource = trustedUrl(typeof args.url === "string" ? args.url : new URL("/mcp", profile.platformUrl).href);
  return { profileName: profile.name, resource: resource.href };
}

function fail(message: string, error: unknown): void {
  console.error(message, error instanceof Error && error.name === "RemoteMcpAuthError" ? error.message : "");
  process.exitCode = 1;
}

const loginCommand = defineCommand({
  meta: { name: "login", description: "Sign in to the hosted Matrix MCP (Matrix Core tools) for this profile" },
  args: { profile: profileArg, url: { type: "string", required: false, description: "Hosted MCP URL (default: <platform>/mcp)" } },
  run: async ({ args }) => {
    try {
      const target = await remoteTarget(args);
      await loginRemoteMcp({ ...target, openBrowser: (url) => {
        console.error(`Opening your browser to sign in to Matrix MCP. If it does not open, visit:\n${url}`);
        openBrowser(url);
      } });
      console.error("Matrix MCP sign-in complete.");
    } catch (error: unknown) { fail("Matrix MCP sign-in failed.", error); }
  },
});

const logoutCommand = defineCommand({
  meta: { name: "logout", description: "Forget this profile's hosted Matrix MCP sign-in" },
  args: { profile: profileArg },
  run: async ({ args }) => {
    try {
      await clearRemoteMcpTokens((await resolveCliProfile({ profile: args.profile })).name);
    } catch (error: unknown) { fail("Matrix MCP sign-out failed.", error); }
  },
});

const bridgeCommand = defineCommand({
  meta: { name: "bridge", description: "Bridge a stdio-only MCP client to the hosted Matrix MCP (Matrix Core tools)" },
  args: { profile: profileArg },
  run: async ({ args }) => {
    try {
      // stdout belongs to the MCP protocol; diagnostics go to stderr only.
      await runRemoteMcpBridge({ profileName: (await resolveCliProfile({ profile: args.profile })).name });
    } catch (error: unknown) { fail("Matrix MCP bridge stopped.", error); }
  },
});

const serveCommand = defineCommand({
  meta: {
    name: "serve",
    description: "Start the Matrix remote-computer MCP server over stdio",
  },
  args: {
    profile: {
      type: "string",
      required: false,
      description: "Matrix CLI profile to use (default: active profile)",
    },
  },
  run: async ({ args }) => {
    const scoped = process.env.MATRIX_TOKEN !== undefined;
    let registry: Awaited<ReturnType<typeof cliApiConnection>> | null = null;
    try {
      registry = await cliApiConnection(args, { transport: "mcp" });
    } catch (error: unknown) {
      const signedOut = error instanceof Error && "code" in error && error.code === "not_authenticated";
      if (!scoped && !signedOut) {
        console.error("Matrix registry tools unavailable; serving the core tools only.", error instanceof Error ? error.name : "UnknownError");
      }
    }
    const scopes = registry?.scopes() ?? null;
    if (scoped && scopes === null) {
      console.error("Matrix MCP token authentication failed.");
      process.exitCode = 1;
      return;
    }
    const server = createMatrixMcpServer({
      profileName: typeof args.profile === "string" ? args.profile : undefined,
      apiOrigin: process.env.MATRIXOS_API_URL,
      ...(registry ? { registry: { client: registry.client, scopes } } : {}),
    });
    try {
      await server.connect(new StdioServerTransport());
    } catch (error: unknown) {
      console.error("Matrix MCP server failed to start.", error instanceof Error ? error.name : "UnknownError");
      process.exitCode = 1;
    }
  },
});

const statusArgs = {
  profile: profileArg,
  json: { type: "boolean", required: false, default: false },
} as const;

/** `matrix mcp status`: your connected MCP servers and whether they work (spec 2773 A5). */
const statusCommand = defineCommand({
  meta: { name: "status", description: "Show your connected MCP servers and their status" },
  args: statusArgs,
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const list = await (await cliApiClient(args)).mcp.servers.list({});
      if (json) { console.log(formatCliSuccess(list)); return; }
      if (list.items.length === 0) { console.log("No MCP servers connected."); return; }
      for (const server of list.items) {
        const state = server.status === "ready" && server.toolCount !== null ? `${server.toolCount} tools` : server.status;
        console.log(`${server.id.padEnd(24)} ${server.name.slice(0, 32).padEnd(32)} ${state}${server.reason ? ` (${server.reason})` : ""}`);
      }
    } catch (error: unknown) {
      reportApiFailure(error, json);
    }
  },
});

const retryCommand = defineCommand({
  meta: { name: "retry", description: "Retry connecting an MCP server (up to 3 tries)" },
  args: { ...statusArgs, server: { type: "positional", required: true, description: "Server id from matrix mcp status" } },
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const result = await (await cliApiClient(args)).mcp.servers.retry({ serverId: String(args.server) });
      console.log(json ? formatCliSuccess(result) : `${result.server.name}: ${result.server.status === "ready" ? `connected, ${result.server.toolCount ?? 0} tools` : `still ${result.server.status}${result.server.reason ? ` (${result.server.reason})` : ""}`} after ${result.attempts} ${result.attempts === 1 ? "try" : "tries"}`);
    } catch (error: unknown) {
      reportApiFailure(error, json);
    }
  },
});

export const mcpCommand = defineCommand({
  meta: {
    name: "mcp",
    description: "Expose Matrix computers (serve) or the hosted Matrix Core MCP (login, bridge) to coding agents",
  },
  subCommands: { serve: serveCommand, login: loginCommand, logout: logoutCommand, bridge: bridgeCommand, status: statusCommand, retry: retryCommand },
  // `matrix mcp` alone serves, as agent configs write it (`claude mcp add matrix -- matrix mcp`).
  default: "serve",
});
