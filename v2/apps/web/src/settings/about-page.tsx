import { currentHost, type DesktopPlatform } from "@mos/client/host";
import { SettingGroup, SettingRow, SettingSection } from "@mos/ui/components/setting-row";
import { Globe, Laptop, Package } from "lucide-react";

import { PageLayout } from "./page-layout";
import { settingAnchor } from "./pages";

const platformNames: Record<DesktopPlatform, string> = { darwin: "macOS", win32: "Windows", linux: "Linux" };

const host = currentHost();

export const AboutPage = () => (
  <PageLayout title="About" description="Which Matrix you are running and where.">
    <SettingSection title="Versions">
      <SettingGroup>
        {host.kind === "desktop" ? (
          <SettingRow
            id={settingAnchor("about", "version")}
            icon={<Package />}
            title="Desktop app"
            description={host.appVersion}
          />
        ) : (
          <SettingRow
            id={settingAnchor("about", "version")}
            icon={<Globe />}
            title="Web app"
            description="Runs in this browser and updates when the page reloads."
          />
        )}
        <SettingRow
          id={settingAnchor("about", "platform")}
          icon={<Laptop />}
          title="Platform"
          description={host.kind === "desktop" ? platformNames[host.platform] : "Web browser"}
        />
      </SettingGroup>
    </SettingSection>
  </PageLayout>
);
