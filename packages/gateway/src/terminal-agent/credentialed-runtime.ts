import { TerminalRuntimeSocketClient, type TerminalRuntimeSocketClientOptions } from "@matrix-os/terminal-runtime";
import type { TerminalCredentialEnvironment, TerminalCredentialLaunchResult, TerminalTabCredentials } from "./tab-credential.js";

type CreateTab = Parameters<TerminalRuntimeSocketClient["createTab"]>;
type Options = TerminalRuntimeSocketClientOptions & {
  credentials: TerminalTabCredentials;
  /** Private transport to the new process. Ordinary CreateTab cannot carry secret environment. */
  createTabWithEnvironment?: (...input: [...CreateTab, TerminalCredentialEnvironment]) => Promise<TerminalCredentialLaunchResult>;
};

/** The shared gateway client covers both owner UI launches and service-originated tabs. */
export class CredentialedTerminalRuntimeClient extends TerminalRuntimeSocketClient {
  constructor(private readonly options: Options) {
    super(options);
  }

  override createTab(...args: CreateTab) {
    const { credentials, createTabWithEnvironment } = this.options;
    if (!createTabWithEnvironment || args[1].nativeHost || (args[1].accessScope ?? "owner") !== "owner") {
      return super.createTab(...args);
    }
    return credentials.launch(async ({ env }) => {
      const result = await createTabWithEnvironment(...args, env);
      const [workspaceId, { tabId }] = args;
      if (result.tab.workspaceId !== workspaceId || (tabId && result.tab.id !== tabId)) return { tab: result.tab };
      return result;
    });
  }

  override terminateTab(...args: Parameters<TerminalRuntimeSocketClient["terminateTab"]>) {
    this.options.credentials.revokeTab(...args);
    return super.terminateTab(...args);
  }

  override deleteTab(...args: Parameters<TerminalRuntimeSocketClient["deleteTab"]>) {
    this.options.credentials.revokeTab(...args);
    return super.deleteTab(...args);
  }

  override paneAction(...args: Parameters<TerminalRuntimeSocketClient["paneAction"]>) {
    if (args[1].type === "close") this.options.credentials.revokeTab(args[0]);
    return super.paneAction(...args);
  }

  override deleteWorkspace(...args: Parameters<TerminalRuntimeSocketClient["deleteWorkspace"]>) {
    if (args[1].confirmTerminate) this.options.credentials.revokeWorkspace(args[0]);
    return super.deleteWorkspace(...args);
  }
}
