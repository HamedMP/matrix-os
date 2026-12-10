import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button, cx, EmptyState, IconButton } from "@matrix-os/studio-ui";
import { useWorkspace } from "@/platform/workspace";
import { pageById, type NavPage, type PageId } from "./nav";
import { AiUsagePage } from "./pages/AiUsage";
import { ComputerDetail } from "./pages/ComputerDetail";
import { ShortcutsPage } from "./pages/Shortcuts";
import { CliPage } from "./pages/Cli";
import { McpPage } from "./pages/Mcp";
import { TerminalPage } from "./pages/Terminal";
import { BrowserPage } from "./pages/Browser";
import { GitPage } from "./pages/Git";
import { ImportChatsPage } from "./pages/ImportChats";
import { NotificationsPage } from "./pages/Notifications";
import { OrchestrationPage, WatchesHooksPage } from "./pages/Orchestration";
import { TaskSourcesPage } from "./pages/TaskSources";
import { VoicePage } from "./pages/Voice";
import { AccountPage } from "./pages/Account";
import { BillingPage } from "./pages/Billing";
import { IdentityPage } from "./pages/Identity";
import { AutonomyPage } from "./pages/Autonomy";
import { CredentialsPage } from "./pages/Credentials";
import { PluginsHooksPage } from "./pages/PluginsHooks";
import { ViewsPluginsPage } from "./pages/ViewsPlugins";
import { OrganizationPage } from "./pages/Organization";
import { SystemPage } from "./pages/System";
import { ConnectAgentPage } from "./pages/ConnectAgent";
import { SessionSearchPage } from "./pages/SessionSearch";
import { SkillsPage } from "./pages/Skills";
import { QuickCommandsPage } from "./pages/QuickCommands";
import { ComputerUsePage } from "./pages/ComputerUse";
import { WorkspaceCleanupPage } from "./pages/WorkspaceCleanup";
import { ConnectAppsPage } from "./pages/ConnectApps";
import { MessagingPage } from "./pages/Messaging";

/** Pages Figma draws on a 1000px column (3g.2 AI usage); the rest use 720px. */
const WIDE: ReadonlySet<PageId> = new Set(["ai-usage"]);
/** Sub-pages with their own breadcrumb segment ("Orchestration / Watches and hooks", 94.4). */
const SUB_LABELS: Readonly<Record<string, string>> = { "orchestration/watches": "Watches and hooks" };
import { AccountPoolPage } from "./pages/AccountPool";
import { AccountsPage } from "./pages/Accounts";
import { AgentsProvidersPage } from "./pages/AgentsProviders";
import { AppearancePage } from "./pages/Appearance";
import { ComputersPage } from "./pages/Computers";
import { leaveSettings, useSettings } from "./store";

/**
 * The Settings page (3g.1 frame): breadcrumb header (48px, ×), then a scrolling 720px column
 * centred in the main card, 28px from the top. Esc steps back from a harness, then leaves Settings.
 */
export function SettingsHome() {
  const pageId = useSettings((state) => state.page);
  const harness = useSettings((state) => state.harness);
  const open = useSettings((state) => state.open);
  const page = pageById(pageId);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [pageId, harness]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("[role=dialog],[role=menu],[role=listbox],input,textarea")) return;
      if (useSettings.getState().harness) open(useSettings.getState().page);
      else leaveSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border-default pr-3 pl-5">
        <nav aria-label="Breadcrumb" className="type-body flex min-w-0 flex-1 items-center gap-1.5">
          <span className="text-text-muted">Settings</span>
          <span aria-hidden className="text-text-faint">/</span>
          {harness ? (
            <>
              <button type="button" onClick={() => open(pageId)} className="rounded-sm font-medium text-text-primary hover:underline">{page.label}</button>
              {SUB_LABELS[`${pageId}/${harness}`] ? <><span aria-hidden className="text-text-faint">/</span><span aria-current="page" className="truncate font-medium text-text-primary">{SUB_LABELS[`${pageId}/${harness}`]}</span></> : null}
            </>
          ) : (
            <span aria-current="page" className="truncate font-medium text-text-primary">{page.label}</span>
          )}
        </nav>
        <IconButton icon={X} label="Close Settings" onClick={leaveSettings} />
      </header>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className={cx("mx-auto flex max-w-[calc(100%-48px)] flex-col pt-7 pb-16", WIDE.has(pageId) && !harness ? "w-[1000px]" : "w-[720px]")}>
          <PageBody page={page} harness={harness} />
        </div>
      </div>
    </div>
  );
}

function PageBody({ page, harness }: { page: NavPage; harness: string | null }) {
  switch (page.id) {
    case "agents-providers":
      return harness ? <AccountPoolPage harness={harness} /> : <AgentsProvidersPage />;
    case "accounts":
      return <AccountsPage />;
    case "ai-usage":
      return <AiUsagePage />;
    case "appearance":
      return <AppearancePage />;
    case "shortcuts":
      return <ShortcutsPage />;
    case "cli":
      return <CliPage />;
    case "mcp":
      return <McpPage />;
    case "terminal":
      return <TerminalPage />;
    case "notifications":
      return <NotificationsPage />;
    case "voice":
      return <VoicePage />;
    case "browser":
      return <BrowserPage />;
    case "git":
      return <GitPage />;
    case "task-sources":
      return <TaskSourcesPage />;
    case "import-chats":
      return <ImportChatsPage />;
    case "orchestration":
      return harness === "watches" ? <WatchesHooksPage /> : <OrchestrationPage />;
    case "account":
      return <AccountPage />;
    case "billing":
      return <BillingPage />;
    case "organization":
      return <OrganizationPage />;
    case "system":
      return <SystemPage />;
    case "identity":
      return <IdentityPage />;
    case "views-plugins":
      return <ViewsPluginsPage />;
    case "plugins-hooks":
      return <PluginsHooksPage />;
    case "credentials":
      return <CredentialsPage />;
    case "autonomy":
      return <AutonomyPage />;
    case "skills":
      return <SkillsPage />;
    case "session-search":
      return <SessionSearchPage />;
    case "connect-agent":
      return <ConnectAgentPage />;
    case "quick-commands":
      return <QuickCommandsPage />;
    case "computer-use":
      return <ComputerUsePage />;
    case "workspace-cleanup":
      return <WorkspaceCleanupPage />;
    case "connect-apps":
      return <ConnectAppsPage />;
    case "messaging":
      return <MessagingPage />;
    case "rabbits-approvals":
      return <Elsewhere page={page} body="Each rabbit's approvals, autonomy and budget are on its own page in Rabbits." open="Open Rabbits" rail="rabbits" />;
    case "schedules":
      return <Elsewhere page={page} body="Schedules have their own page: what runs when, the last runs and what fires next." open="Open Schedules" rail="schedules" />;
    case "installed-apps":
      return <Elsewhere page={page} body="Your apps, the Store and app updates live in Apps." open="Open Apps" rail="apps" />;
    case "computers":
      return harness ? <ComputerDetail cardId={harness} /> : <ComputersPage />;
    default:
      return <NotBuilt page={page} />;
  }
}

/** A setting whose real home is a page of its own: one line and the way there. */
function Elsewhere({ page, body, open, rail }: { page: NavPage; body: string; open: string; rail: string }) {
  return (
    <EmptyState
      icon={page.icon}
      title={page.label}
      description={body}
      actions={<Button variant="outline" onClick={() => useWorkspace.getState().showRailHome(rail)}>{open}</Button>}
      className="mt-16 self-center"
    />
  );
}

function NotBuilt({ page }: { page: NavPage }) {
  return (
    <EmptyState
      icon={page.icon}
      title={page.label}
      description={`This page isn't built in the new Studio yet.${page.figma ? ` Figma ${page.figma}.` : ""}`}
      className="mt-16 self-center"
    />
  );
}
