import MessagingSection from "./sections/MessagingSection";
import {
  AppWindow,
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
import RuntimeSection from "./sections/RuntimeSection";
import AgentsProvidersAdapter from "./AgentsProvidersAdapter";
import IdentityPersonalitySection from "./sections/IdentityPersonalitySection";
import BillingSection from "./sections/BillingSection";
import IntegrationsSettingsSection from "../integrations/IntegrationsSettingsSection";
import CliSection from "../plugins/CliSection";
import McpServersSection from "../plugins/McpServersSection";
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

export type SettingsSectionId =
  | "account"
  | "appearance"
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

export interface SettingsSectionEntry { id: SettingsSectionId; label: string; icon: React.ReactNode; group: string }

export const SETTINGS_SECTIONS: SettingsSectionEntry[] = [
  { id: "agents-providers", label: "Agents & providers", icon: <Bot size={15} />, group: "AI" },
  { id: "messaging", label: "Messaging", icon: <Blocks size={15} />, group: "Integrations" },
  { id: "services", label: "Connect Apps", icon: <Blocks size={15} />, group: "Integrations" },
  { id: "mcps", label: "MCPs", icon: <Server size={15} />, group: "Integrations" },
  { id: "skills", label: "Skills", icon: <Sparkles size={15} />, group: "Integrations" },
  { id: "ai-usage", label: "AI usage", icon: <Sparkles size={15} />, group: "AI" },
  { id: "chat-import", label: "Import chats", icon: <Upload size={15} />, group: "Integrations" },
  { id: "cli", label: "CLI", icon: <SquareTerminal size={15} />, group: "Integrations" },
  { id: "appearance", label: "Appearance", icon: <Palette size={15} />, group: "You" },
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

const SECTIONS = SETTINGS_SECTIONS;
const SECTIONS_BY_GROUP = SECTIONS.reduce<Record<string, typeof SECTIONS>>((grouped, item) => {
  (grouped[item.group] ??= []).push(item);
  return grouped;
}, {});
const SECTION_GROUPS = Object.keys(SECTIONS_BY_GROUP);

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return SECTIONS.some((candidate) => candidate.id === value);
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
  return (
    <nav
      aria-label="Settings sections"
      className="flex h-full w-full flex-col gap-0.5 overflow-y-auto px-2 py-3"
      style={{ background: "var(--sidebar)", color: "var(--sidebar-foreground)" }}
    >
      {SECTION_GROUPS.map((group) => (
        <div key={group} className="mb-1 flex flex-col gap-0.5">
          <span className="px-2 pt-2.5 pb-1 text-[11px] font-medium" style={{ color: "var(--text-tertiary)" }}>
            {group}
          </span>
          {SECTIONS_BY_GROUP[group]?.filter((s) => installsAvailable || s.id !== "installed-apps").map((s) => {
            const active = s.id === section;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onSectionChange(s.id)}
                aria-current={active ? "page" : undefined}
                className={`flex h-7 items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors duration-100 ${active ? "bg-[var(--bg-selected)] font-medium" : "hover:bg-[var(--bg-hover)]"}`}
                style={{ color: active ? "var(--text-primary)" : "var(--text-secondary)" }}
              >
                <span className="flex size-4 items-center justify-center [&_svg]:size-[15px]" style={{ color: active ? "var(--text-primary)" : "var(--text-tertiary)" }}>{s.icon}</span>
                {s.label}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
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
  const [localSection, setLocalSection] = useState<SettingsSectionId>("agents-providers");
  const requestedSection = useUi((s) => s.requestedSettingsSection);
  const section = controlledSection ?? localSection;
  const selectSection = onSectionChange ?? setLocalSection;

  // Deep links (for example the provider recovery CTA) request a section
  // before opening or focusing the Settings tab; consume it once.
  useEffect(() => {
    if (!requestedSection) return;
    if (controlledSection !== undefined) return;
    const resolvedSection = resolveSettingsSectionId(requestedSection);
    if (resolvedSection) setLocalSection(resolvedSection);
    useUi.getState().clearRequestedSettingsSection();
  }, [controlledSection, requestedSection]);

  return (
    <div className="flex min-h-0 flex-1">
      {controlledSection === undefined ? (
        <div className="w-[232px] shrink-0 border-r" style={{ borderColor: "var(--border-subtle)" }}>
          <SettingsSidebar section={section} onSectionChange={selectSection} />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[780px] px-8 py-7">
          {section === "account" ? <AccountSection /> : null}
          {section === "billing" ? <BillingSection /> : null}
          {section === "appearance" ? <AppearanceSection /> : null}
          {section === "shortcuts" ? <ShortcutsSection /> : null}
          {section === "installed-apps" ? <InstalledAppsSection /> : null}
          {section === "organization" ? <OrganizationSection /> : null}
          {section === "runtime" ? <RuntimeSection /> : null}
          {section === "agents-providers" ? <AgentsProvidersAdapter automaticCreditRefreshEnabled={automaticCreditRefreshEnabled} /> : null}
          {section === "identity-personality" ? <IdentityPersonalitySection /> : null}
          {section === "messaging" ? <MessagingSection /> : null}
          {section === "services" ? <IntegrationsSettingsSection active={active} /> : null}
          {section === "mcps" ? <><McpServersSection /><ExternalMcpApprovalsSection /></> : null}
          {section === "skills" ? <SkillsSection /> : null}
          {section === "ai-usage" ? <AiUsageSection /> : null}
          {section === "chat-import" ? <ChatImportSection /> : null}
          {section === "cli" ? <CliSection /> : null}
          {section === "cron" ? <CronSection /> : null}
          {section === "system" ? <SystemSection /> : null}
        </div>
      </div>
    </div>
  );
}
