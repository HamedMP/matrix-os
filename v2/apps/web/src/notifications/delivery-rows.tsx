import { agentEvents, notificationSounds, type AgentEvent, type NotificationPreferences } from "@mos/contracts";
import { IconButton } from "@mos/ui/components/icon-button";
import { Select } from "@mos/ui/components/select";
import { SettingRow } from "@mos/ui/components/setting-row";
import { Switch } from "@mos/ui/components/switch";
import { Play } from "lucide-react";

import { setEventPreference } from "./preferences";
import { playSound, soundLabels } from "./sounds";

export const eventTitles: Readonly<Record<AgentEvent, string>> = {
  "needs-you": "Needs you",
  finished: "Finished",
  failed: "Failed",
};

export const eventPhrases: Readonly<Record<AgentEvent, string>> = {
  "needs-you": "an agent needs you",
  finished: "an agent finishes",
  failed: "an agent fails",
};

const soundOptions = notificationSounds.map((value) => ({ value, label: soundLabels[value] }));

export const notificationAnchor = (entry: string) => `setting-notifications-${entry}`;

const Columns = () => (
  <div aria-hidden="true" className="flex h-8 items-center gap-3 border-b border-border bg-muted px-4">
    <span className="flex-1 text-caption text-muted-foreground">Event</span>
    <span className="w-16 text-center text-caption text-muted-foreground">Banner</span>
    <span className="w-16 text-center text-caption text-muted-foreground">Desktop</span>
    <span className="w-40 text-caption text-muted-foreground">Sound</span>
  </div>
);

type RowProps = {
  readonly event: AgentEvent;
  readonly preferences: NotificationPreferences;
  readonly systemAvailable: boolean;
};

const DeliveryRow = ({ event, preferences, systemAvailable }: RowProps) => {
  const choice = preferences.events[event];
  const title = eventTitles[event];
  const phrase = eventPhrases[event];
  return (
    <SettingRow
      id={notificationAnchor(`delivery-${event}`)}
      title={title}
      control={
        <>
          <span className="flex w-16 justify-center">
            <Switch
              label={`Banner when ${phrase}`}
              checked={choice.toast}
              disabled={!choice.enabled}
              onCheckedChange={(toast) => setEventPreference(event, { toast })}
            />
          </span>
          <span className="flex w-16 justify-center">
            <Switch
              label={`Desktop notification when ${phrase}`}
              checked={choice.system && systemAvailable}
              disabled={!choice.enabled || !systemAvailable}
              onCheckedChange={(system) => setEventPreference(event, { system })}
            />
          </span>
          <span className="flex w-40 items-center gap-1">
            {choice.sound === "none" ? (
              <span aria-hidden="true" className="size-control shrink-0" />
            ) : (
              <IconButton
                label={`Play ${soundLabels[choice.sound]}`}
                icon={<Play />}
                onClick={() => playSound(choice.sound, preferences.volume)}
              />
            )}
            <Select
              label={`Sound when ${phrase}`}
              hideLabel
              variant="chip"
              options={soundOptions}
              value={choice.sound}
              onValueChange={(sound) => {
                setEventPreference(event, { sound });
                playSound(sound, preferences.volume);
              }}
            />
          </span>
        </>
      }
    />
  );
};

export const DeliveryRows = ({
  preferences,
  systemAvailable,
}: {
  readonly preferences: NotificationPreferences;
  readonly systemAvailable: boolean;
}) => (
  <>
    <Columns />
    {agentEvents.map((event) => (
      <DeliveryRow key={event} event={event} preferences={preferences} systemAvailable={systemAvailable} />
    ))}
  </>
);
