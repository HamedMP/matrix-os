import { Button } from "@mos/ui/components/button";
import { Popover } from "@mos/ui/components/popover";
import { ChevronDown } from "lucide-react";

import { NotificationsSettings } from "../notifications/settings-page";
import { useSettingsScope } from "../settings-scope";
import { AboutPage } from "../settings/about-page";
import { AgentsPage } from "../settings/agents-page";
import { AppearancePage } from "../settings/appearance-page";
import { ComputerPage } from "../settings/computer-page";
import { KeyboardPage } from "../settings/keyboard-page";
import { settingsPages } from "../settings/pages";
import { SettingsNav } from "../settings/settings-nav";
import { SettingsWindow } from "../settings/settings-screen";
import { useSettingsPage } from "../settings/state";
import { useWorld } from "../world";
import type { AppProps } from "./registry";

const pages = {
  appearance: AppearancePage,
  keyboard: KeyboardPage,
  notifications: NotificationsSettings,
  agents: AgentsPage,
  about: AboutPage,
};

const SettingsInPlace = () => {
  const scope = useSettingsScope();
  const page = useSettingsPage();
  const computer = useWorld().computers.find((entry) => entry.id === scope);
  const Page = pages[page];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-5">
        <span className="text-muted-foreground">Settings</span>
        <Popover
          title="Settings pages"
          trigger={
            <Button variant="ghost" title="Choose settings page · ↵">
              {computer?.name ?? settingsPages[page].title}
              <ChevronDown />
            </Button>
          }
        >
          <div className="max-h-80 overflow-y-auto">
            <SettingsNav />
          </div>
        </Popover>
      </header>
      <div className="@container min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-10">
        {computer ? <ComputerPage computer={computer} /> : <Page />}
      </div>
    </div>
  );
};

export const SettingsApp = ({ inPlace }: AppProps) => (inPlace ? <SettingsInPlace /> : <SettingsWindow />);
