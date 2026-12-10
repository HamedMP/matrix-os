import {
  AppWindow, Archive, Bell, Brush, Building2, CircleUser, Clock, Command, CreditCard, Download, ExternalLink, FolderGit2, Gauge, Globe,
  History, KeyRound, Keyboard, Link2, ListChecks, Lock, MessageSquare, Mic, Monitor, PanelsTopLeft, Plug, PlugZap, Puzzle, Server, ShieldCheck,
  Cpu, Smartphone, Sparkles, SquareTerminal, Terminal, Trash2, UserRound, Wallet, Workflow,
} from "lucide-react";
import { RabbitsIcon, SwarmIcon, type Glyph } from "@matrix-os/studio-ui";

/**
 * Settings nav (Figma Studio/Settings nav `3097:52019`): every page in six groups. The open group
 * follows the selected page; other groups collapse to their header. `built` pages have a real
 * screen in this app; the rest open a calm "not built yet" page so every row stays clickable.
 */
export type PageId =
  | "agents-providers" | "accounts" | "ai-usage" | "orchestration" | "mcp" | "connect-agent" | "skills" | "share-skills" | "computer-use" | "rabbits-approvals" | "voice"
  | "messaging" | "connect-apps" | "import-chats" | "task-sources"
  | "computers" | "schedules" | "terminal" | "quick-commands" | "browser" | "mobile-emulator" | "git" | "workspace-cleanup" | "artifacts" | "shared-links" | "session-search" | "cli" | "shortcuts" | "installed-apps"
  | "appearance" | "views-plugins" | "notifications" | "identity"
  | "account" | "billing" | "organization" | "credentials"
  | "system" | "plugins-hooks" | "autonomy";

export interface NavPage { id: PageId; label: string; icon: Glyph; tag?: string; figma?: string; built?: boolean }
export interface NavGroup { id: string; label: string; pages: readonly NavPage[] }

export const NAV: readonly NavGroup[] = [
  { id: "ai", label: "AI", pages: [
    { id: "agents-providers", label: "Agents & providers", icon: SwarmIcon, figma: "3048:9886", built: true },
    { id: "accounts", label: "Accounts", icon: Wallet, figma: "3063:19360", built: true },
    { id: "ai-usage", label: "AI usage", icon: Gauge, figma: "3077:27602", built: true },
    { id: "orchestration", label: "Orchestration", icon: Workflow, figma: "3079:28244", built: true },
    { id: "mcp", label: "MCP & connectors", icon: Plug, figma: "3062:18339", built: true },
    { id: "connect-agent", label: "Connect your agent", icon: KeyRound, figma: "3117:66816", built: true },
    { id: "skills", label: "Skills", icon: Sparkles, figma: "3049:11140", built: true },
    { id: "share-skills", label: "Share skills", icon: ExternalLink, figma: "3088:36456" },
    { id: "computer-use", label: "Computer use", icon: Monitor, figma: "3086:37571", built: true },
    { id: "rabbits-approvals", label: "Rabbits & approvals", icon: RabbitsIcon, figma: "3148:95225" },
    { id: "voice", label: "Voice", icon: Mic, figma: "3127:74000", built: true },
  ] },
  { id: "connect", label: "Connect", pages: [
    { id: "messaging", label: "Messaging", icon: MessageSquare, figma: "3048:11353", built: true },
    { id: "connect-apps", label: "Connect apps", icon: PlugZap, figma: "3048:12110", built: true },
    { id: "task-sources", label: "Task sources", icon: ListChecks, figma: "3080:30313", built: true },
    { id: "import-chats", label: "Import chats", icon: Download, figma: "3049:11861", built: true },
  ] },
  { id: "workspace", label: "Workspace", pages: [
    { id: "computers", label: "Computers", icon: Server, figma: "3049:12637", built: true },
    { id: "schedules", label: "Schedules", icon: Clock, figma: "3049:13350", built: true },
    { id: "terminal", label: "Terminal", icon: Terminal, figma: "3113:57957", built: true },
    { id: "quick-commands", label: "Quick commands", icon: Command, figma: "3088:37835", built: true },
    { id: "browser", label: "Browser", icon: Globe, figma: "3114:64281", built: true },
    { id: "mobile-emulator", label: "Mobile emulator", icon: Smartphone, figma: "3088:38285" },
    { id: "git", label: "Git & source control", icon: FolderGit2, built: true },
    { id: "workspace-cleanup", label: "Workspace cleanup", icon: Trash2, figma: "3086:38033", built: true },
    { id: "artifacts", label: "Artifacts", icon: Archive, figma: "3086:38510" },
    { id: "shared-links", label: "Shared links", icon: Link2, figma: "3088:36915" },
    { id: "session-search", label: "Agent session search", icon: History, figma: "3088:37386", built: true },
    { id: "cli", label: "CLI", icon: SquareTerminal, figma: "3049:14058", built: true },
    { id: "shortcuts", label: "Shortcuts", icon: Keyboard, figma: "3049:14827", built: true },
    { id: "installed-apps", label: "Installed apps", icon: AppWindow, figma: "3049:15592", built: true },
  ] },
  { id: "interface", label: "Interface", pages: [
    { id: "appearance", label: "Appearance", icon: Brush, figma: "3050:12976", built: true },
    { id: "views-plugins", label: "Views & plugins", icon: PanelsTopLeft, tag: "NEW", figma: "3115:64000", built: true },
    { id: "notifications", label: "Notifications", icon: Bell, figma: "3084:33005", built: true },
    { id: "identity", label: "Identity & personality", icon: UserRound, figma: "3050:13691", built: true },
  ] },
  { id: "account", label: "Account", pages: [
    { id: "account", label: "Account", icon: CircleUser, figma: "3050:14426", built: true },
    { id: "billing", label: "Billing", icon: CreditCard, figma: "3050:15183", built: true },
    { id: "organization", label: "Organization", icon: Building2, figma: "3050:15940", built: true },
    { id: "credentials", label: "Credentials vault", icon: Lock, figma: "3135:77928", built: true },
  ] },
  { id: "advanced", label: "Advanced", pages: [
    { id: "plugins-hooks", label: "Plugins & hooks", icon: Puzzle, figma: "3086:34247", built: true },
    { id: "autonomy", label: "Autonomy & policy", icon: ShieldCheck, figma: "3135:76947", built: true },
    { id: "system", label: "System", icon: Cpu, figma: "3050:16681", built: true },
  ] },
];

export const ALL_PAGES: readonly NavPage[] = NAV.flatMap((group) => group.pages);

export function pageById(id: PageId): NavPage {
  return ALL_PAGES.find((page) => page.id === id) ?? ALL_PAGES[0]!;
}

export function groupOf(id: PageId): NavGroup {
  return NAV.find((group) => group.pages.some((page) => page.id === id)) ?? NAV[0]!;
}

/** Search settings: case-insensitive match on the label and group, built pages first. */
export function searchPages(query: string): NavPage[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hits = NAV.flatMap((group) => group.pages.filter((page) => page.label.toLowerCase().includes(needle) || group.label.toLowerCase().startsWith(needle)));
  return hits.sort((a, b) => Number(Boolean(b.built)) - Number(Boolean(a.built)));
}
