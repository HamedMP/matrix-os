import { useId, type ReactNode } from "react";
import { SettingsCard, SettingsRow } from "../settings/SettingsRow.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";

export function StudioDefaultsGroup({ children }: { children: ReactNode }) {
  const heading = useId();
  return <section className="mx-provider-defaults" aria-labelledby={heading}>
    <h3 id={heading} className="mx-settings-card__title">Defaults</h3>
    <SettingsCard>{children}</SettingsCard>
  </section>;
}

export function NewChatDefaultRow({ control }: { control: ReactNode }) {
  return <SettingsRow label="New chats use" description={`Harness and model for ${formatShortcut("Mod+N")}`} control={control} />;
}
