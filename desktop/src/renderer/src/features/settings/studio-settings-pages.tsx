import { registerSettingsPage, settingsPages, type SettingsHostContext, type SettingsPage } from "@matrix-os/ui/settings";
import {
  type LucideIcon,
  AppWindow,
  Bell,
  Blocks,
  Bot,
  Clock,
  CreditCard,
  Cpu,
  KeyboardIcon,
  Palette,
  Server,
  Sparkles,
  SquareTerminal,
  Upload,
  UserRound,
  UsersIcon,
} from "@renderer/lib/hugeicons";

/**
 * Electron Desktop pages for the Studio v2 Settings frame (spec 2792 LC-11,
 * D1), the same frame Web uses. Today's sections mount unchanged until each
 * owner registers its own page.
 */
export interface DesktopSettingsContext {
  automaticCreditRefreshEnabled: boolean;
  active: boolean;
}

/** Listed only where this computer can install apps (same rule as the old sidebar). */
export const INSTALLED_APPS_FLAG = "installed_apps_available";

const icon = (Icon: LucideIcon) => function NavIcon({ className }: { className?: string }) {
  return <Icon size={15} className={className} />;
};
const ctx = (context: SettingsHostContext) => context as unknown as DesktopSettingsContext;

const PAGES: SettingsPage[] = [
  {
    id: "agents-providers", group: "ai", order: 0, label: "Agents & providers", icon: icon(Bot),
    load: async () => {
      const [{ default: AgentsProvidersAdapter }, { DesktopAccountPool }] = await Promise.all([
        import("./AgentsProvidersAdapter"), import("./DesktopAccountPool"),
      ]);
      return function AgentsPage({ context }) {
        return (
          <>
            <AgentsProvidersAdapter studioRoutes studioAccounts={<DesktopAccountPool />} automaticCreditRefreshEnabled={ctx(context).automaticCreditRefreshEnabled} />
          </>
        );
      };
    },
  },
  { id: "usage", group: "ai", order: 1, label: "AI usage", icon: icon(Sparkles), keywords: ["cost", "tokens", "spend"], load: async () => (await import("./sections/AiUsageStudioPage")).default },
  {
    id: "mcp", group: "ai", order: 2, label: "MCP & connectors", icon: icon(Server), keywords: ["mcps", "servers"],
    load: async () => {
      const [{ McpStatusPanel }, { default: McpServersSection }, { default: ExternalMcpApprovalsSection }, { default: DesktopMcpApprovals }, { McpEditRequestProvider, McpStudioPage }] = await Promise.all([
        import("../plugins/McpStatusPanel"), import("../plugins/McpServersSection"), import("../plugins/ExternalMcpApprovalsSection"), import("./DesktopMcpApprovals"),
        import("@matrix-os/ui/mcp-settings"),
      ]);
      // Figma 3g.19, as on Web: the Matrix MCP card (built-ins, status, failure cards) first; Approvals (owner policy)
      // sits above the pending external writes.
      return function McpPage() {
        return <McpStudioPage>{tab => <McpEditRequestProvider>
          {tab === "core" ? <McpStatusPanel /> : null}
          <McpServersSection view={tab} />
          {tab === "core" ? <><DesktopMcpApprovals /><ExternalMcpApprovalsSection /></> : null}
        </McpEditRequestProvider>}</McpStudioPage>;
      };
    },
  },
  // Skills isn't registered for the paid beta, as on Web (HIDDEN_SECTION_IDS rule on both hosts, lead).
  {
    id: "integrations", group: "connect", order: 0, label: "Connect apps", icon: icon(Blocks), keywords: ["services"],
    load: async () => {
      const { default: ConnectAppsSection } = await import("../integrations/ConnectAppsSection");
      return function ConnectPage({ context }) { return <ConnectAppsSection studio active={ctx(context).active} />; };
    },
  },
  { id: "messaging", group: "connect", order: 1, label: "Messaging", icon: icon(Blocks), load: async () => (await import("./sections/MessagingSection")).default },
  { id: "cli", group: "connect", order: 2, label: "CLI", icon: icon(SquareTerminal), load: async () => (await import("../plugins/CliSection")).default },
  { id: "chat-import", group: "workspace", order: 0, label: "Import chats", icon: icon(Upload), load: async () => (await import("./sections/ChatImportSection")).default },
  { id: "runtime", group: "workspace", order: 1, label: "Computers", icon: icon(Server), load: async () => (await import("./sections/RuntimeSection")).default },
  { id: "cron", group: "workspace", order: 2, label: "Schedules", icon: icon(Clock), load: async () => (await import("./sections/CronSection")).default },
  // Figma 19.1: Terminal sits with the workspace pages; its theme gallery, looks, fonts and cursor (Hamed 2026-12-13).
  {
    id: "terminal", group: "workspace", order: 3, label: "Terminal", icon: icon(SquareTerminal), flag: "studio_v2_terminals",
    keywords: ["theme", "font", "cursor", "palette", "colors", "import", "ghostty", "iterm", "scrollback"],
    load: async () => (await import("./sections/TerminalSettingsSection")).default,
  },
  {
    id: "installed-apps", group: "workspace", order: 4, label: "Installed apps", icon: icon(AppWindow), flag: INSTALLED_APPS_FLAG,
    load: async () => (await import("./sections/InstalledAppsSection")).default,
  },
  // t14m 3g.13: the shared Studio Appearance page; the classic section serves the flags-off Settings.
  { id: "appearance", group: "interface", order: 0, label: "Appearance", icon: icon(Palette), load: async () => (await import("./sections/StudioAppearanceSection")).default },
  { id: "notifications", group: "interface", order: 1, label: "Notifications", icon: icon(Bell), load: async () => (await import("./sections/NotificationsSection")).default },
  { id: "shortcuts", group: "interface", order: 2, label: "Shortcuts", icon: icon(KeyboardIcon), load: async () => (await import("./sections/ShortcutsSection")).default },
  { id: "account", group: "account", order: 0, label: "Account", icon: icon(UserRound), keywords: ["sign out", "delete"], load: async () => (await import("./sections/AccountStudioPage")).default },
  { id: "billing", group: "account", order: 1, label: "Billing", icon: icon(CreditCard), keywords: ["plan", "invoice", "payment"], load: async () => (await import("./sections/BillingStudioPage")).default },
  { id: "organization", group: "account", order: 2, label: "Organization", icon: icon(UsersIcon), load: async () => (await import("../organization/OrganizationSection")).default },
  { id: "identity-personality", group: "account", order: 3, label: "Identity & personality", icon: icon(Sparkles), load: async () => (await import("./sections/IdentityPersonalitySection")).default },
  { id: "system", group: "advanced", order: 0, label: "System", icon: icon(Cpu), keywords: ["version", "update", "channel"], load: async () => (await import("./sections/SystemStudioPage")).default },
];

let registered = false;

export function ensureDesktopSettingsPages(): void {
  if (registered) return;
  registered = true;
  // A hot reload re-runs this module while the shared registry keeps its pages: skip ids already there.
  for (const page of PAGES) if (!settingsPages.get(page.id)) registerSettingsPage(page);
}
