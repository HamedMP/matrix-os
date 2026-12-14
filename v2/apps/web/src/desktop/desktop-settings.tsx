import { useSettingsScope } from "../settings-scope";
import { ColorScheme } from "../settings/color-scheme";
import { InterfaceSection } from "../settings/interface-section";
import { PageLayout } from "../settings/page-layout";
import { SettingsNav } from "../settings/settings-nav";
import { SettingsWindow } from "../settings/settings-screen";
import { useSettingsPage } from "../settings/state";
import { TerminalSection } from "../settings/terminal-section";
import { ThemeSection } from "../settings/theme-section";
import { WallpaperSettings } from "./wallpaper";

export const DesktopSettings = () => {
  const page = useSettingsPage();
  const scope = useSettingsScope();
  if (page !== "appearance" || scope !== null) return <SettingsWindow />;
  return (
    <div className="flex h-full min-h-0 text-body text-foreground">
      <nav aria-label="Settings" className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto bg-chrome p-2">
        <SettingsNav />
      </nav>
      <div className="@container min-h-0 min-w-0 flex-1 overflow-y-auto px-6 pt-5 pb-10">
        <PageLayout title="Appearance" description="How Matrix looks on this computer. Changes apply right away.">
          <WallpaperSettings />
          <ColorScheme />
          <ThemeSection />
          <InterfaceSection />
          <TerminalSection />
        </PageLayout>
      </div>
    </div>
  );
};
