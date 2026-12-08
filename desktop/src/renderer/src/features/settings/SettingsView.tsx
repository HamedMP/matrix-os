import { ConnectAgentDisabled } from "@matrix-os/ui/connect-agent";
import MessagingSection from "./sections/MessagingSection";
import {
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
import { useEffect, useState } from "react";
import AccountSection from "./sections/AccountSection";
import AppearanceSection from "./sections/AppearanceSection";
import ViewsPluginsSection from "./sections/ViewsPluginsSection";
import ConnectAgentSection from "./sections/ConnectAgentSection";
import { useDesktopStudioFlag } from "../../lib/matrix-client";
import RuntimeSection from "./sections/RuntimeSection";
import AgentsProvidersAdapter from "./AgentsProvidersAdapter";
import IdentityPersonalitySection from "./sections/IdentityPersonalitySection";
import BillingSection from "./sections/BillingSection";
import IntegrationsSettingsSection from "../integrations/IntegrationsSettingsSection";
import CliSection from "../plugins/CliSection";
import McpServersSection from "../plugins/McpServersSection";
import { McpStatusPanel } from "../plugins/McpStatusPanel";
import ExternalMcpApprovalsSection from "../plugins/ExternalMcpApprovalsSection";
import SkillsSection from "../plugins/SkillsSection";
import CronSection from "./sections/CronSection";
import SystemSection from "./sections/SystemSection";
import AiUsageSection from "./sections/AiUsageSection";
import "@matrix-os/ui/ai-usage.css";
import "@matrix-os/ui/shortcuts.css";
import ShortcutsSection from "./sections/ShortcutsSection";
import ChatImportSection from "./sections/ChatImportSection";
import InstalledAppsSection from "./sections/InstalledAppsSection";
import { useInstalledApps } from "../installed-apps/installed-apps";
import { useUi } from "../../stores/ui";
import OrganizationSection from "../organization/OrganizationSection";
import NotificationsSection from "./sections/NotificationsSection";
import { SettingsFrame as StudioSettingsFrame, SettingsPageArea, SettingsRegistryNav, resolveSettingsSectionId as resolveStudioSectionId, settingsPages } from "@matrix-os/ui/settings";
import { studioLifecycleEnabledNow, useStudioLifecycleEnabled } from "./studio-lifecycle-flag";
import DesktopVoiceSettings, { VoiceSettingsIcon, useVoiceSettingsVisible } from "../voice/DesktopVoiceSettings";
import { lifecycleFlagsOn } from "@matrix-os/ui/billing";
import "@matrix-os/ui/settings.css";
import { ensureDesktopSettingsPages } from "./studio-settings-pages";
import { useDesktopSettingsFlagOn } from "./desktop-settings-flags";
import { ensureDesktopUsageSegment } from "./studio-status-usage";
import { ensureDesktopSettingsCommands } from "./studio-commands";

// Studio v2 (spec 2792 LC-11): pages for the shared frame; shown only when the flags are on.
ensureDesktopSettingsPages();
ensureDesktopUsageSegment();
ensureDesktopSettingsCommands();

export type SettingsSectionId =
  | "account"
  | "appearance"
  | "views-plugins"
  | "connect-agent"
  | "notifications"
  | "voice"
  | "shortcuts"
  | "installed-apps"
  | "organization"
  | "billing"
  | "runtime"
  | "agents-providers"
  | "identity-personality"
  | "messaging"
  | "services"
  | "mcps"
  | "skills"
  | "ai-usage"
  | "chat-import"
  | "cli"
  | "cron"
  | "system";

const SECTIONS: { id: SettingsSectionId; label: string; icon: React.ReactNode; group: string }[] = [
  { id: "agents-providers", label: "Agents & providers", icon: <Bot size={15} />, group: "AI" },
  { id: "messaging", label: "Messaging", icon: <Blocks size={15} />, group: "Integrations" },
  { id: "services", label: "Connect Apps", icon: <Blocks size={15} />, group: "Integrations" },
  { id: "mcps", label: "MCPs", icon: <Server size={15} />, group: "Integrations" },
  { id: "skills", label: "Skills", icon: <Sparkles size={15} />, group: "Integrations" },
  { id: "ai-usage", label: "AI usage", icon: <Sparkles size={15} />, group: "AI" },
  { id: "chat-import", label: "Import chats", icon: <Upload size={15} />, group: "Integrations" },
  { id: "cli", label: "CLI", icon: <SquareTerminal size={15} />, group: "Integrations" },
  { id: "connect-agent", label: "Connect your agent", icon: <SquareTerminal size={15} />, group: "Integrations" },
  { id: "notifications", label: "Notifications", icon: <Bell size={15} />, group: "You" },
  { id: "voice", label: "Voice", icon: <VoiceSettingsIcon />, group: "You" },
  { id: "appearance", label: "Appearance", icon: <Palette size={15} />, group: "You" },
  { id: "views-plugins", label: "Views & plugins", icon: <AppWindow size={15} />, group: "You" },
  { id: "shortcuts", label: "Shortcuts", icon: <KeyboardIcon size={15} />, group: "You" },
  { id: "installed-apps", label: "Installed apps", icon: <AppWindow size={15} />, group: "You" },
  { id: "account", label: "Account", icon: <UserRound size={15} />, group: "You" },
  { id: "billing", label: "Billing", icon: <CreditCard size={15} />, group: "You" },
  { id: "organization", label: "Organization", icon: <UsersIcon size={15} />, group: "Organization" },
  { id: "identity-personality", label: "Identity & personality", icon: <Sparkles size={15} />, group: "Machine" },
  { id: "runtime", label: "Computers", icon: <Server size={15} />, group: "Machine" },
  { id: "cron", label: "Schedules", icon: <Clock size={15} />, group: "Machine" },
  { id: "system", label: "System", icon: <Cpu size={15} />, group: "Machine" },
];

const SECTIONS_BY_GROUP = SECTIONS.reduce<Record<string, typeof SECTIONS>>((grouped, item) => {
  (grouped[item.group] ??= []).push(item);
  return grouped;
}, {});
const SECTION_GROUPS = Object.keys(SECTIONS_BY_GROUP);

/** Connect your agent, or its disabled state while the public API is off (spec 2773 E14). */
function ConnectAgentGate() {
  return useDesktopStudioFlag("studio_v2_api") ? <ConnectAgentSection /> : <ConnectAgentDisabled />;
}

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  // Studio v2 pages are registered by id (spec 2792 LC-11); old ids redirect to them.
  if (studioLifecycleEnabledNow()) return settingsPages.get(resolveStudioSectionId(value)) !== undefined;
  return SECTIONS.some((candidate) => candidate.id === value);
}


// Shared-frame ids whose page has another id in this view (spec 2792 LC-11).
const LEGACY_SECTION_IDS: Readonly<Record<string, SettingsSectionId>> = { usage: "ai-usage", integrations: "services", mcp: "mcps" };

/**
 * The page this view shows for a saved id when the shared frame is off. A
 * page picked while the lifecycle flag was on stays reachable after the flag
 * turns off: its old id, or the first page when this view has no such page.
 */
export function legacySettingsSectionId(value: string): SettingsSectionId {
  const id = Object.hasOwn(LEGACY_SECTION_IDS, value) ? LEGACY_SECTION_IDS[value]! : value;
  return SECTIONS.some((candidate) => candidate.id === id) ? id as SettingsSectionId : "agents-providers";
}

export function resolveSettingsSectionId(value: string): SettingsSectionId | null {
  if (value === "agent" || value === "providers") return "agents-providers";
  return isSettingsSectionId(value) ? value : null;
}

export function SettingsSidebar({
  section,
  onSectionChange,
}: {
  section: SettingsSectionId;
  onSectionChange: (section: SettingsSectionId) => void;
}) {
  // Installed apps is listed only where this computer can install them.
  const installsAvailable = useInstalledApps()?.available === true;
  const viewsPluginsEnabled = useDesktopStudioFlag("studio_v2_api");
  const voiceVisible = useVoiceSettingsVisible();
  const studio = useStudioLifecycleEnabled();
  const flagOn = useDesktopSettingsFlagOn();
  if (studio) {
    // The host's sidebar becomes the shared Settings nav (spec 2792 LC-11),
    // bounded to the sidebar so expanded groups scroll instead of overflowing.
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto" data-testid="settings-sidebar-scroll">
        <SettingsRegistryNav
          activeId={section}
          onNavigate={(id) => onSectionChange(id as SettingsSectionId)}
          flagOn={flagOn}
        />
      </div>
    );
  }
  const current = legacySettingsSectionId(section);
  // Connect your agent stays listed for Studio v2 owners while the API is off, to show why (E14).
  const studioEnabled = useDesktopStudioFlag("studio_v2");
  return (
    <nav
      aria-label="Settings sections"
      className="flex h-full w-full flex-col gap-0.5 overflow-y-auto p-2"
      style={{ background: "var(--sidebar)", color: "var(--sidebar-foreground)" }}
    >
      {SECTION_GROUPS.map((group) => (
        <div key={group} className="mb-1 flex flex-col gap-0.5">
          <span className="px-2.5 pt-2 pb-1 text-xs font-normal" style={{ color: "var(--text-tertiary)" }}>
            {group}
          </span>
          {SECTIONS_BY_GROUP[group]?.filter((s) => (installsAvailable || s.id !== "installed-apps") && (viewsPluginsEnabled || (s.id !== "views-plugins" && s.id !== "connect-agent")) && (voiceVisible || s.id !== "voice")).map((s) => {
            const active = s.id === current;
          {SECTIONS_BY_GROUP[group]?.filter((s) => (installsAvailable || s.id !== "installed-apps") && (viewsPluginsEnabled || (s.id !== "views-plugins" && (s.id !== "connect-agent" || studioEnabled)))).map((s) => {
            const active = s.id === section;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onSectionChange(s.id)}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm font-medium transition-colors duration-100 ${active ? "bg-[var(--sidebar-accent)]" : "hover:bg-[var(--sidebar-accent)]"}`}
                style={{ color: active ? "var(--sidebar-accent-foreground)" : "var(--text-secondary)" }}
              >
                <span style={{ color: active ? "var(--sidebar-accent-foreground)" : "var(--text-tertiary)" }}>{s.icon}</span>
                {s.label}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/**
 * The Studio v2 Settings (spec 2792 LC-11), the same pages Web lists. In the
 * app the host's sidebar is the nav (SettingsSidebar), so a controlled view
 * renders only the page area; standalone, it renders nav and page together.
 */
function StudioSettingsView({ section, controlled, onNavigate, automaticCreditRefreshEnabled, active }: {
  section: string;
  controlled: boolean;
  onNavigate: (id: string) => void;
  automaticCreditRefreshEnabled: boolean;
  active: boolean;
}) {
  const flagOn = useDesktopSettingsFlagOn();
  const context = { automaticCreditRefreshEnabled, active };
  return (
    <div className="flex min-h-0 flex-1">
      {controlled
        ? <SettingsPageArea activeId={section} context={context} flagOn={flagOn} />
        : <StudioSettingsFrame activeId={section} onNavigate={onNavigate} flagOn={flagOn} context={context} />}
    </div>
  );
}

export default function SettingsView({
  section: controlledSection,
  onSectionChange,
  automaticCreditRefreshEnabled = false,
  active = true,
}: {
  automaticCreditRefreshEnabled?: boolean;
  active?: boolean;
  section?: SettingsSectionId;
  onSectionChange?: (section: SettingsSectionId) => void;
} = {}) {
  const studio = useStudioLifecycleEnabled();
  const [localSection, setLocalSection] = useState<SettingsSectionId>("agents-providers");
  const requestedSection = useUi((s) => s.requestedSettingsSection);
  const section = controlledSection ?? localSection;
  const selectSection = onSectionChange ?? setLocalSection;

  // Deep links (for example the provider recovery CTA) request a section
  // before opening or focusing the Settings tab; consume it once.
  useEffect(() => {
    if (!requestedSection) return;
    if (controlledSection !== undefined) return;
    const resolvedSection = studioLifecycleEnabledNow()
      ? requestedSection as SettingsSectionId
      : resolveSettingsSectionId(requestedSection);
    if (resolvedSection) setLocalSection(resolvedSection);
    useUi.getState().clearRequestedSettingsSection();
  }, [controlledSection, requestedSection]);

  if (studio) {
    return (
      <StudioSettingsView
        section={section}
        controlled={controlledSection !== undefined}
        onNavigate={(id) => selectSection(id as SettingsSectionId)}
        automaticCreditRefreshEnabled={automaticCreditRefreshEnabled}
        active={active}
      />
    );
  }

  const legacySection = legacySettingsSectionId(section);
  return (
    <div className="flex min-h-0 flex-1">
      {controlledSection === undefined ? (
        <SettingsSidebar section={legacySection} onSectionChange={selectSection} />
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="w-full px-5 py-4">
          {section === "account" ? <AccountSection /> : null}
          {section === "billing" ? <BillingSection /> : null}
          {section === "notifications" ? <NotificationsSection /> : null}
          {section === "voice" ? <DesktopVoiceSettings /> : null}
          {section === "appearance" ? <AppearanceSection /> : null}
          {section === "views-plugins" ? <ViewsPluginsSection /> : null}
          {section === "connect-agent" ? <ConnectAgentGate /> : null}
          {section === "shortcuts" ? <ShortcutsSection /> : null}
          {section === "installed-apps" ? <InstalledAppsSection /> : null}
          {section === "organization" ? <OrganizationSection /> : null}
          {section === "runtime" ? <RuntimeSection /> : null}
          {section === "agents-providers" ? <AgentsProvidersAdapter automaticCreditRefreshEnabled={automaticCreditRefreshEnabled} /> : null}
          {section === "identity-personality" ? <IdentityPersonalitySection /> : null}
          {section === "messaging" ? <MessagingSection /> : null}
          {section === "services" ? <IntegrationsSettingsSection active={active} /> : null}
          {section === "mcps" ? <><McpStatusPanel /><McpServersSection /><ExternalMcpApprovalsSection /></> : null}
          {section === "skills" ? <SkillsSection /> : null}
          {section === "ai-usage" ? <AiUsageSection /> : null}
          {section === "chat-import" ? <ChatImportSection /> : null}
          {section === "cli" ? <CliSection /> : null}
          {section === "cron" ? <CronSection /> : null}
          {section === "system" ? <SystemSection /> : null}
          {legacySection === "account" ? <AccountSection /> : null}
          {legacySection === "billing" ? <BillingSection /> : null}
          {legacySection === "notifications" ? <NotificationsSection /> : null}
          {legacySection === "appearance" ? <AppearanceSection /> : null}
          {legacySection === "shortcuts" ? <ShortcutsSection /> : null}
          {legacySection === "installed-apps" ? <InstalledAppsSection /> : null}
          {legacySection === "organization" ? <OrganizationSection /> : null}
          {legacySection === "runtime" ? <RuntimeSection /> : null}
          {legacySection === "agents-providers" ? <AgentsProvidersAdapter automaticCreditRefreshEnabled={automaticCreditRefreshEnabled} /> : null}
          {legacySection === "identity-personality" ? <IdentityPersonalitySection /> : null}
          {legacySection === "messaging" ? <MessagingSection /> : null}
          {legacySection === "services" ? <IntegrationsSettingsSection active={active} /> : null}
          {legacySection === "mcps" ? <><McpServersSection /><ExternalMcpApprovalsSection /></> : null}
          {legacySection === "skills" ? <SkillsSection /> : null}
          {legacySection === "ai-usage" ? <AiUsageSection /> : null}
          {legacySection === "chat-import" ? <ChatImportSection /> : null}
          {legacySection === "cli" ? <CliSection /> : null}
          {legacySection === "cron" ? <CronSection /> : null}
          {legacySection === "system" ? <SystemSection /> : null}
        </div>
      </div>
    </div>
  );
}
