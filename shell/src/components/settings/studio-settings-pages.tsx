"use client";

import { KeyboardIcon } from "lucide-react";
import { registerSettingsPage, settingsPages, type SettingsHostContext, type SettingsPage } from "@matrix-os/ui/settings";
import { AccountPoolNavigationContext, type AccountPoolNavigationRequest } from "@matrix-os/ui/ai-accounts";
import {
  Bell,
  CableIcon,
  CreditCardIcon,
  MessageSquareIcon,
  MonitorIcon,
  PaletteIcon,
  ServerIcon,
  SparklesIcon,
  UploadIcon,
  UserIcon,
  UsersIcon,
} from "@/lib/hugeicons";
import type { ComputerSetupSelection } from "./sections/BillingPanel";
import type { OpenSettingsTerminal } from "@/lib/provider-settings-identity";

/**
 * Web Settings pages for the Studio v2 frame (spec 2792 LC-11, D1). Today's
 * sections mount unchanged; each owner moves its page into its own
 * registration as it lands. Channels, Skills, Security, Cron and Plugins are
 * not registered (they were hidden), so they are not listed.
 */
export interface ShellSettingsContext {
  open: boolean;
  mobile: boolean;
  poolRequest?: AccountPoolNavigationRequest | null;
  billingActive: boolean | null;
  billingMode: "settings" | "provisioning" | "device-setup" | "add-computer";
  onBillingCheckoutIntent?: (selection: ComputerSetupSelection) => boolean | void;
  onBillingCheckoutNavigate?: (url: string) => void;
  billingCheckoutReturnPath?: string;
  billingCheckoutRuntimeSlot?: string;
  onOpenProviderTerminalSession?: OpenSettingsTerminal;
  onOpenGithubDisconnectTerminal?: (sessionId: string) => void;
  onOpenImportedChat?: (chatId: string) => void;
}

/** Hosted-only pages (Billing, Organization) carry this flag; self-hosted frames answer it off. */
export const HOSTED_ONLY_FLAG = "matrix_hosted";

const ctx = (context: SettingsHostContext) => context as unknown as ShellSettingsContext;

const PAGES: SettingsPage[] = [
  {
    id: "agents-providers", group: "ai", order: 0, label: "Agents & providers", icon: SparklesIcon,
    keywords: ["harness", "model", "provider", "claude", "codex"],
    load: async () => {
      const [{ AgentSection }, { AccountPoolSection }, { SettingsComputerBoundary }] = await Promise.all([
        import("./sections/AgentSection"), import("./sections/AccountPoolSection"), import("./sections/SettingsComputerBoundary"),
      ]);
      return function AgentsPage({ context }) {
        const host = ctx(context);
        return (
          <SettingsComputerBoundary>
            <AccountPoolNavigationContext.Provider value={host.poolRequest ?? null}>
              <AgentSection studioRoutes studioAccounts={<AccountPoolSection />} automaticCreditRefreshEnabled={host.open} onOpenTerminal={host.onOpenProviderTerminalSession} />
            </AccountPoolNavigationContext.Provider>
          </SettingsComputerBoundary>
        );
      };
    },
  },
  {
    id: "usage", group: "ai", order: 1, label: "AI usage", icon: SparklesIcon, keywords: ["cost", "tokens", "spend"],
    load: async () => (await import("./sections/AiUsageStudioPage")).AiUsageStudioPage,
  },
  {
    // Same page and id as Electron, so old `mcps` links land on MCP on both surfaces (D4 makes it the only mount).
    id: "mcp", group: "ai", order: 2, label: "MCP & connectors", icon: ServerIcon, keywords: ["mcps", "servers"],
    load: async () => {
      const [{ McpStatusPanel }, { CustomMcpServersPanel }, { ShellExternalMcpApprovalsSection }, { WebMcpApprovals }, { McpEditRequestProvider, McpStudioPage }] = await Promise.all([
        import("./sections/McpStatusPanel"), import("./sections/CustomMcpServersPanel"), import("@/components/ShellExternalMcpApprovalsPill"),
        import("./sections/WebMcpApprovals"), import("@matrix-os/ui/mcp-settings"),
      ]);
      // Core MCP status (Figma 12.1) lives here, not on Connect apps. Figma 3g.19 splits it into Core MCP / Connectors;
      // its Approvals card (owner policy) follows Add MCP by URL, above the pending external writes.
      return function McpPage() {
        return <McpStudioPage>{tab => tab === "core"
          ? <McpEditRequestProvider><McpStatusPanel /><CustomMcpServersPanel view="core" /><WebMcpApprovals /><ShellExternalMcpApprovalsSection /></McpEditRequestProvider>
          : <CustomMcpServersPanel view="connectors" />}</McpStudioPage>;
      };
    },
  },
  {
    id: "integrations", group: "connect", order: 0, label: "Connect apps", icon: CableIcon, keywords: ["integrations", "mcp"],
    load: async () => {
      const { ConnectAppsSection } = await import("./sections/ConnectAppsSection");
      return function ConnectPage({ context }) {
        const host = ctx(context);
        return <ConnectAppsSection studio active={host.open} onOpenGithubDisconnectTerminal={host.onOpenGithubDisconnectTerminal} />;
      };
    },
  },
  {
    id: "messaging", group: "connect", order: 1, label: "Messaging", icon: MessageSquareIcon, keywords: ["telegram", "slack", "whatsapp"],
    load: async () => {
      const { MessagingSection } = await import("./sections/MessagingSection");
      return function MessagingPage() { return <MessagingSection studio />; };
    },
  },
  {
    // Same id as Electron (`runtime`); Web's old `computers` id redirects here. Self-hosted keeps it too.
    id: "runtime", group: "workspace", order: 1, label: "Computers", icon: MonitorIcon, keywords: ["computers", "connect", "rename"],
    load: async () => {
      const { ComputersSection } = await import("./sections/ComputersSection");
      return function ComputersPage() { return <ComputersSection studio />; };
    },
  },
  {
    id: "chat-import", group: "workspace", order: 0, label: "Import chats", icon: UploadIcon,
    load: async () => {
      const { ChatImportSection } = await import("./sections/ChatImportSection");
      return function ImportPage({ context }) {
        return <ChatImportSection studio onOpenChat={ctx(context).onOpenImportedChat} />;
      };
    },
  },
  {
    id: "appearance", group: "interface", order: 0, label: "Appearance", icon: PaletteIcon, keywords: ["theme", "dark", "wallpaper"],
    // t14m 3g.13: the shared Studio Appearance page; the classic section serves the flags-off Settings.
    load: async () => (await import("./sections/StudioAppearanceSection")).StudioAppearanceSection,
  },
  {
    id: "shortcuts", group: "interface", order: 2, label: "Shortcuts", icon: KeyboardIcon,
    load: async () => (await import("@matrix-os/ui/studio")).LibrarySettings,
  },
  {
    id: "notifications", group: "interface", order: 1, label: "Notifications", icon: Bell,
    load: async () => {
      const { NotificationsSection } = await import("./sections/NotificationsSection");
      return function NotificationsPage({ context }) {
        return <NotificationsSection studio mobile={ctx(context).mobile} />;
      };
    },
  },
  {
    id: "account", group: "account", order: 0, label: "Account", icon: UserIcon, flag: HOSTED_ONLY_FLAG,
    keywords: ["sign out", "delete", "profile"],
    load: async () => (await import("./sections/AccountStudioPage")).AccountStudioPage,
  },
  {
    id: "identity-personality", group: "account", order: 3, label: "Identity & personality", icon: UserIcon, keywords: ["soul"],
    load: async () => (await import("./sections/IdentityPersonalitySection")).IdentityPersonalitySection,
  },
  {
    id: "billing", group: "account", order: 1, label: "Billing", icon: CreditCardIcon, flag: HOSTED_ONLY_FLAG,
    keywords: ["plan", "invoice", "payment", "upgrade"],
    load: async () => {
      const { BillingStudioPage } = await import("./sections/BillingStudioPage");
      return function BillingPage({ context }) {
        const host = ctx(context);
        return (
          <BillingStudioPage
            mode={host.billingMode}
            onCheckoutIntent={host.onBillingCheckoutIntent}
            onCheckoutNavigate={host.onBillingCheckoutNavigate}
            checkoutReturnPath={host.billingCheckoutReturnPath}
            checkoutRuntimeSlot={host.billingCheckoutRuntimeSlot}
          />
        );
      };
    },
  },
  {
    id: "organization", group: "account", order: 2, label: "Organization", icon: UsersIcon, flag: HOSTED_ONLY_FLAG,
    load: async () => (await import("./sections/OrganizationSection")).default,
  },
  {
    id: "system", group: "advanced", order: 0, label: "System", icon: MonitorIcon, keywords: ["version", "update", "channel"],
    load: async () => {
      const { SystemStudioPage } = await import("./sections/SystemStudioPage");
      return function SystemPage({ context }) {
        return <SystemStudioPage billingActive={ctx(context).billingActive !== false} />;
      };
    },
  },
];

let registered = false;

/** Registers the Web pages once per page load (module-level, idempotent). */
export function ensureShellSettingsPages(): void {
  if (registered) return;
  registered = true;
  // A hot reload re-runs this module while the shared registry keeps its pages: skip ids already there.
  for (const page of PAGES) if (!settingsPages.get(page.id)) registerSettingsPage(page);
}
