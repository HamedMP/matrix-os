import { IconButton } from "@mos/ui/components/icon-button";
import { useRouter } from "@tanstack/react-router";
import { X } from "lucide-react";

import { useSettingsScope } from "../settings-scope";
import { useWorld } from "../world";
import { AboutPage } from "./about-page";
import { AgentsPage } from "./agents-page";
import { AppearancePage } from "./appearance-page";
import { ComputerPage } from "./computer-page";
import { NotificationsSettings } from "../notifications/settings-page";
import { KeyboardPage } from "./keyboard-page";
import { closeSettings } from "./leave";
import { settingsPages } from "./pages";
import { SettingsNav } from "./settings-nav";
import { useSettingsPage } from "./state";

const useCurrentSettings = () => {
  const world = useWorld();
  const scope = useSettingsScope();
  const page = useSettingsPage();
  const computer = world.computers.find((candidate) => candidate.id === scope);
  if (computer) return { title: computer.name, content: <ComputerPage computer={computer} /> };
  const content =
    page === "appearance" ? (
      <AppearancePage />
    ) : page === "keyboard" ? (
      <KeyboardPage />
    ) : page === "notifications" ? (
      <NotificationsSettings />
    ) : page === "agents" ? (
      <AgentsPage />
    ) : (
      <AboutPage />
    );
  return { title: settingsPages[page].title, content };
};

export const SettingsScreen = () => {
  const router = useRouter();
  const world = useWorld();
  const { title, content } = useCurrentSettings();
  return (
    <div className="flex min-h-full flex-col">
      <div className="sticky top-0 z-10 flex h-11 shrink-0 items-center gap-1.5 border-b border-border bg-background pr-3 pl-5">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-body">
          <span className="text-muted-foreground">Settings</span>
          <span aria-hidden="true" className="text-faint-foreground">
            /
          </span>
          <span aria-current="page" className="truncate font-medium">
            {title}
          </span>
        </nav>
        <IconButton size="sm" label="Close settings" icon={<X />} onClick={() => closeSettings(router, world)} />
      </div>
      <div className="@container mx-auto w-full max-w-4xl px-8 pt-8 pb-16">{content}</div>
    </div>
  );
};

export const SettingsWindow = () => {
  const { content } = useCurrentSettings();
  return (
    <div className="flex h-full min-h-0 text-body text-foreground">
      <nav aria-label="Settings" className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto bg-chrome p-2">
        <SettingsNav />
      </nav>
      <div className="@container min-h-0 min-w-0 flex-1 overflow-y-auto px-6 pt-5 pb-10">{content}</div>
    </div>
  );
};
