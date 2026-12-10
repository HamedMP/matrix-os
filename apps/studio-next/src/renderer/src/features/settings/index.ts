import { Command, Settings } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { useQuickCommands } from "./data/quick-commands";
import { QuickCommandsOverlay, useQuickPicker } from "./QuickCommands";
import { SettingsHome } from "./SettingsHome";
import { SettingsSidebar } from "./SettingsSidebar";
import { ShortcutOverrides } from "./ShortcutOverrides";
import { useUsage } from "./data/usage-store";
import { openSettings } from "./store";
import { useSpendItem } from "./usage-status";

/**
 * Settings (Figma 53 · Settings `3102:57488`): a takeover of the main card with its own nav.
 * Built: Agents & providers 3g.1 + account pool 34.11, Accounts 5.5, Appearance 3g.13, Computers 3g.8.
 */
export default defineFeature({
  id: "settings",
  rail: { label: "Settings", icon: Settings, order: 100, position: "bottom" },
  sidebar: SettingsSidebar,
  home: SettingsHome,
  takeover: true,
  overlays: [ShortcutOverrides, QuickCommandsOverlay],
  statusItems: [{ id: "settings.spend", side: "right", order: 40, useItem: useSpendItem }],
  commands: [
    { id: "settings.open", title: "Open Settings", keys: "mod+,", group: "Settings", run: () => openSettings() },
    { id: "settings.agents", title: "Settings · Agents & providers", group: "Settings", run: () => openSettings("agents-providers") },
    { id: "settings.accounts", title: "Settings · Accounts and usage", group: "Settings", run: () => openSettings("accounts") },
    { id: "settings.usage", title: "Settings · AI usage", group: "Settings", run: () => openSettings("ai-usage") },
    { id: "settings.budgets", title: "Settings · Budgets & forecast", group: "Settings", run: () => { useUsage.getState().set({ mode: "limits" }); openSettings("ai-usage"); } },
    { id: "settings.shortcuts", title: "Settings · Shortcuts", group: "Settings", run: () => openSettings("shortcuts") },
    { id: "settings.appearance", title: "Settings · Appearance", group: "Settings", run: () => openSettings("appearance") },
    { id: "settings.computers", title: "Settings · Computers", group: "Settings", run: () => openSettings("computers") },
    { id: "settings.cli", title: "Settings · CLI", group: "Settings", run: () => openSettings("cli") },
    { id: "settings.mcp", title: "Settings · MCP & connectors", group: "Settings", run: () => openSettings("mcp") },
    { id: "settings.task-sources", title: "Settings · Task sources", group: "Settings", run: () => openSettings("task-sources") },
    { id: "settings.notifications", title: "Settings · Notifications", group: "Settings", run: () => openSettings("notifications") },
    { id: "settings.voice", title: "Settings · Voice", group: "Settings", run: () => openSettings("voice") },
    { id: "settings.browser", title: "Settings · Browser", group: "Settings", run: () => openSettings("browser") },
    { id: "settings.git", title: "Settings · Git & source control", group: "Settings", run: () => openSettings("git") },
    { id: "settings.orchestration", title: "Settings · Orchestration", group: "Settings", run: () => openSettings("orchestration") },
    { id: "settings.watches", title: "Settings · Watches and hooks", group: "Settings", run: () => openSettings("orchestration", "watches") },
    { id: "settings.import-chats", title: "Settings · Import chats", group: "Settings", run: () => openSettings("import-chats") },
    { id: "settings.quick-commands", title: "Settings · Quick commands", group: "Settings", run: () => openSettings("quick-commands") },
    {
      id: "quick-commands.run", title: "Run a quick command", group: "Terminals", icon: Command,
      enabled: () => useQuickCommands.getState().showInPalette && useQuickCommands.getState().commands.length > 0,
      run: () => useQuickPicker.getState().set(true),
    },
  ],
});
