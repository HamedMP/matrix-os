import { agentEvents, defaultNotificationPreferences, type AgentEvent } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { SettingGroup, SettingRow, SettingSection } from "@mos/ui/components/setting-row";
import { Slider } from "@mos/ui/components/slider";
import { Switch } from "@mos/ui/components/switch";
import { BellRing } from "lucide-react";

import { PageLayout } from "../settings/page-layout";
import { DeliveryRows, notificationAnchor } from "./delivery-rows";
import { setDoNotDisturb, setEventPreference, setVolume, useNotificationPreferences } from "./preferences";
import { requestSystemAccess, useSystemAccess, type SystemAccess } from "./system";
import { sendTestNotification } from "./test";

const whenRows: Readonly<Record<AgentEvent, { readonly title: string; readonly description: string }>> = {
  "needs-you": { title: "An agent needs you", description: "Approvals, questions and permission prompts." },
  finished: { title: "An agent finishes", description: "Runs that complete while you look elsewhere." },
  failed: { title: "An agent fails", description: "Runs that stop with an error." },
};

const accessText: Readonly<Record<Exclude<SystemAccess, "granted">, string>> = {
  ask: "Allow this browser to show system banners while Matrix is in the background.",
  denied: "Blocked in this browser's site settings. Allow notifications there to turn them on.",
  unsupported: "This browser cannot show system notifications.",
};

const percent = (value: number) => `${Math.round(value * 100)}%`;

const SystemAccessRow = ({ access }: { readonly access: Exclude<SystemAccess, "granted"> }) => (
  <SettingRow
    id={notificationAnchor("desktop")}
    title="Desktop notifications"
    description={accessText[access]}
    control={
      access === "ask" ? (
        <Button
          onClick={() => {
            void requestSystemAccess();
          }}
        >
          Allow
        </Button>
      ) : undefined
    }
  />
);

export const NotificationsSettings = () => {
  const preferences = useNotificationPreferences();
  const access = useSystemAccess();

  return (
    <PageLayout
      title="Notifications"
      description="Banners, sounds and desktop alerts when an agent needs you or stops."
      actions={
        <Button onClick={() => sendTestNotification("needs-you")}>
          <BellRing />
          Send test notification
        </Button>
      }
    >
      <SettingSection title="When to notify">
        <SettingGroup>
          {agentEvents.map((event) => (
            <SettingRow
              key={event}
              id={notificationAnchor(event)}
              title={whenRows[event].title}
              description={whenRows[event].description}
              control={
                <Switch
                  label={whenRows[event].title}
                  checked={preferences.events[event].enabled}
                  onCheckedChange={(enabled) => setEventPreference(event, { enabled })}
                />
              }
            />
          ))}
        </SettingGroup>
      </SettingSection>

      <SettingSection
        title="Where"
        description="Banners show inside Matrix. Desktop notifications show while it is in the background."
      >
        <SettingGroup>
          <DeliveryRows preferences={preferences} systemAvailable={access === "granted"} />
          {access === "granted" ? null : <SystemAccessRow access={access} />}
        </SettingGroup>
      </SettingSection>

      <SettingSection title="Sound">
        <SettingGroup>
          <SettingRow
            id={notificationAnchor("volume")}
            title="Volume"
            control={
              <Slider
                label="Notification volume"
                value={preferences.volume}
                min={0}
                max={1}
                step={0.05}
                format={percent}
                onValueChange={setVolume}
                onReset={() => setVolume(defaultNotificationPreferences.volume)}
                resetLabel="Reset volume"
              />
            }
          />
          <SettingRow
            id={notificationAnchor("do-not-disturb")}
            title="Do not disturb"
            description="Silences sounds and desktop notifications. Banners still show."
            control={
              <Switch label="Do not disturb" checked={preferences.doNotDisturb} onCheckedChange={setDoNotDisturb} />
            }
          />
        </SettingGroup>
      </SettingSection>
    </PageLayout>
  );
};
