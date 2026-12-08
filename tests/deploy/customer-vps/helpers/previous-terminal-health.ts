// The generation-aware fixture bundle has only the Zellij health command.
// Its reader is the frozen pre-2706 workspace store from the earlier release.
import { deepStrictEqual } from "node:assert";
import { TerminalRuntimeSocketClient } from "../../../../packages/terminal-runtime/src/socket-client.js";
import { TerminalWorkspaceStore } from "../../../terminal-runtime/fixtures/pre-2706-workspace-store.js";

if (process.argv[2] !== "--health-check") throw new Error("Unsupported prior-release action");
const previous = new TerminalWorkspaceStore({ homePath: process.env.MATRIX_HOME! });
const client = new TerminalRuntimeSocketClient({ socketPath: process.env.MATRIX_TERMINAL_RUNTIME_SOCKET!, timeoutMs: 5_000 });
const refs = (workspaces: Awaited<ReturnType<typeof previous.listWorkspaces>>) =>
  workspaces.flatMap(workspace => workspace.tabs.map(tab => `${workspace.id}:${tab.id}`)).sort();
deepStrictEqual(refs(await previous.listWorkspaces()), refs(await client.listWorkspaces()));
