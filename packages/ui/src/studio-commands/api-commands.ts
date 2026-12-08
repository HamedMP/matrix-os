import { canRetry } from "../mcp-settings/model";
import { BUILTIN_VIEW_SUMMARIES, resolveLaunchView, type ViewList } from "@matrix-os/contracts/view-registry";
import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";

/** WS-3's `registerStudioCommand` input (D12); taken as a parameter so WS-2 imports no WS-3 code. */
export interface StudioCommandSpec {
  id: string;
  title: string;
  group: string;
  keywords?: string[];
  shortcut?: string;
  flag?: string;
  run(host?: unknown): void | Promise<void>;
}
export type RegisterStudioCommand = (command: StudioCommandSpec) => unknown;

/** What these commands need from a Studio host (Web or Electron). */
export interface ApiCommandHost {
  openSettings(sectionId: "views-plugins" | "appearance" | "connect-agent"): void;
  openViewPicker(): void;
  /** Opens a view id returned by resolveLaunchView. */
  launchView(viewId: string): void;
  /** The cached views.list, or null before it loads. */
  viewList(): ViewList | null;
  listMcpServers(): Promise<{ items: McpServerSummary[] }>;
  retryMcpServer(serverId: string): Promise<{ server: McpServerSummary }>;
  notify(message: string): void;
}

const FLAG = "studio_v2_api";

/**
 * Spec 2773 "Keyboard-first": the ⌘K commands for views, themes, tokens and
 * MCP. The integrator calls this once per Studio host with WS-3's register.
 */
export function registerApiStudioCommands(register: RegisterStudioCommand, host: ApiCommandHost): void {
  register({ id: "ws2.views.switch", title: "Switch view…", group: "Views", keywords: ["layout", "skin"], flag: FLAG, run: () => host.openViewPicker() });
  for (const view of BUILTIN_VIEW_SUMMARIES.filter((summary) => summary.tier === "builtin")) {
    register({
      id: `ws2.views.open.${view.id}`, title: `Switch to ${view.title}`, group: "Views", keywords: ["view", view.title.toLowerCase()], flag: FLAG,
      run: () => {
        const launch = resolveLaunchView(host.viewList(), view.id);
        if (launch.refused) host.notify(`${view.title} isn't available, so Matrix opened your default view.`);
        host.launchView(launch.id);
      },
    });
  }
  register({ id: "ws2.views.install-git", title: "Install view from Git URL…", group: "Views", keywords: ["plugin", "git"], flag: FLAG, run: () => host.openSettings("views-plugins") });
  register({ id: "ws2.themes.apply", title: "Apply theme…", group: "Themes", keywords: ["appearance", "colour", "color", "accent"], flag: FLAG, run: () => host.openSettings("appearance") });
  register({ id: "ws2.tokens.new", title: "New access token…", group: "Agents", keywords: ["token", "api", "mcp"], flag: FLAG, run: () => host.openSettings("connect-agent") });
  register({ id: "ws2.tokens.revoke", title: "Revoke token…", group: "Agents", keywords: ["token"], flag: FLAG, run: () => host.openSettings("connect-agent") });
  register({ id: "ws2.tokens.activity", title: "Open external agent activity", group: "Agents", keywords: ["audit", "log", "token"], flag: FLAG, run: () => host.openSettings("connect-agent") });
  register({
    id: "ws2.mcp.retry", title: "Retry MCP server", group: "Agents", keywords: ["mcp", "server", "reconnect"], flag: FLAG,
    run: async () => {
      let failed: McpServerSummary[];
      try {
        failed = (await host.listMcpServers()).items.filter((server) => server.enabled && server.status !== "ready" && server.status !== "pending" && canRetry(server));
      } catch (error: unknown) {
        console.warn("[ws2-commands] MCP list failed", error instanceof Error ? error.name : "UnknownError");
        host.notify("Couldn't load your MCP servers. Try again in a moment.");
        return;
      }
      if (failed.length === 0) { host.notify("All MCP servers are connected."); return; }
      const results = await Promise.allSettled(failed.slice(0, 10).map((server) => host.retryMcpServer(server.id)));
      const back = results.filter((result) => result.status === "fulfilled" && result.value.server.status === "ready").length;
      host.notify(back === failed.length ? `Reconnected ${back} MCP ${back === 1 ? "server" : "servers"}.` : `${back} of ${failed.length} MCP servers reconnected.`);
    },
  });
}
