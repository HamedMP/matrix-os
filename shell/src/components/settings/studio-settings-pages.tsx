"use client";

import { registerSettingsPage, settingsPages, type SettingsHostContext, type SettingsPage } from "@matrix-os/ui/settings";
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
import { IntegrationConnectionStatus } from "./sections/IntegrationConnectionStatus";
import type { IntegrationsData } from "./sections/use-integrations-data";

/**
 * Web Settings pages for the Studio v2 frame (spec 2792 LC-11, D1). Today's
 * sections mount unchanged; each owner moves its page into its own
 * registration as it lands. Channels, Skills, Security, Cron and Plugins are
 * not registered (they were hidden), so they are not listed.
 */
export interface ShellSettingsContext {
  open: boolean;
  mobile: boolean;
  billingActive: boolean | null;
  billingMode: "settings" | "provisioning" | "device-setup" | "add-computer";
  onBillingCheckoutIntent?: (selection: ComputerSetupSelection) => boolean | void;
  onBillingCheckoutNavigate?: (url: string) => void;
  billingCheckoutReturnPath?: string;
  billingCheckoutRuntimeSlot?: string;
  onOpenProviderTerminalSession?: (sessionId: string) => void;
  onOpenGithubDisconnectTerminal?: (sessionId: string) => void;
  onOpenImportedChat?: (chatId: string) => void;
}

/** Hosted-only pages (Billing, Organization) carry this flag; self-hosted frames answer it off. */
export const HOSTED_ONLY_FLAG = "matrix_hosted";

type StudioSettingsContext = ShellSettingsContext & { integrations: IntegrationsData };
const ctx = (context: SettingsHostContext) => context as unknown as StudioSettingsContext;

const PAGES: SettingsPage[] = [
  {
    id: "agents-providers", group: "ai", order: 0, label: "Agents & providers", icon: SparklesIcon,
    keywords: ["harness", "model", "provider", "claude", "codex"],
    load: async () => {
      const { AgentSection } = await import("./sections/AgentSection");
      return function AgentsPage({ context }) {
        const host = ctx(context);
        return <AgentSection automaticCreditRefreshEnabled={host.open} onOpenTerminal={host.onOpenProviderTerminalSession} />;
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
      const [{ CustomMcpServersPanel }, { ShellExternalMcpApprovalsSection }] = await Promise.all([
        import("./sections/CustomMcpServersPanel"), import("@/components/ShellExternalMcpApprovalsPill"),
      ]);
      return function McpPage({ context }) {
        const { integrations } = ctx(context);
        return (
          <>
            <IntegrationConnectionStatus {...integrations} />
            {!integrations.loading ? (
              <CustomMcpServersPanel connectedApps={integrations.connected} appNames={integrations.appNames} />
            ) : null}
            <ShellExternalMcpApprovalsSection />
          </>
        );
      };
    },
  },
  {
    id: "integrations", group: "connect", order: 0, label: "Connect apps", icon: CableIcon, keywords: ["integrations", "mcp"],
    load: async () => {
      const { IntegrationsSection } = await import("./sections/IntegrationsSection");
      return function ConnectPage({ context }) {
        const host = ctx(context);
        // MCP lives on its own page in this frame, so it is mounted once (Codex review P1).
        return <IntegrationsSection data={host.integrations} active={host.open} onOpenGithubDisconnectTerminal={host.onOpenGithubDisconnectTerminal} showMcp={false} />;
      };
    },
  },
  {
    id: "messaging", group: "connect", order: 1, label: "Messaging", icon: MessageSquareIcon, keywords: ["telegram", "slack", "whatsapp"],
    load: async () => (await import("./sections/MessagingSection")).MessagingSection,
  },
  {
    // Same id as Electron (`runtime`); Web's old `computers` id redirects here. Self-hosted keeps it too.
    id: "runtime", group: "workspace", order: 1, label: "Computers", icon: MonitorIcon, keywords: ["computers", "connect", "rename"],
    load: async () => (await import("./sections/ComputersSection")).ComputersSection,
  },
  {
    id: "chat-import", group: "workspace", order: 0, label: "Import chats", icon: UploadIcon,
    load: async () => {
      const { ChatImportSection } = await import("./sections/ChatImportSection");
      return function ImportPage({ context }) {
        return <ChatImportSection onOpenChat={ctx(context).onOpenImportedChat} />;
      };
    },
  },
  {
    id: "appearance", group: "interface", order: 0, label: "Appearance", icon: PaletteIcon, keywords: ["theme", "dark", "wallpaper"],
    load: async () => (await import("./sections/AppearanceSection")).AppearanceSection,
  },
  {
    id: "notifications", group: "interface", order: 1, label: "Notifications", icon: Bell,
    load: async () => {
      const { NotificationsSection } = await import("./sections/NotificationsSection");
      return function NotificationsPage({ context }) {
        return <NotificationsSection mobile={ctx(context).mobile} />;
      };
    },
  },
  {
    id: "identity-personality", group: "account", order: 0, label: "Identity & personality", icon: UserIcon, keywords: ["soul"],
    load: async () => (await import("./sections/IdentityPersonalitySection")).IdentityPersonalitySection,
  },
  {
    id: "billing", group: "account", order: 1, label: "Billing", icon: CreditCardIcon, flag: HOSTED_ONLY_FLAG,
    keywords: ["plan", "invoice", "payment", "upgrade"],
    load: async () => {
      const { BillingSection } = await import("./sections/BillingSection");
      return function BillingPage({ context }) {
        const host = ctx(context);
        return (
          <BillingSection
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
      const { SystemSection } = await import("./sections/SystemSection");
      return function SystemPage({ context }) {
        return <SystemSection billingActive={ctx(context).billingActive !== false} />;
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
