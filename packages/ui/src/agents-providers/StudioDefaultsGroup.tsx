import { useId, type ReactNode } from "react";
import { SettingsCard, SettingsRow } from "../settings/SettingsRow.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import { Switch } from "../studio/primitives/Switch.js";

/** One wording for a Defaults card that couldn't load (chat defaults and the Computers Defaults card). */
export const DEFAULTS_UNAVAILABLE_LABEL = "Defaults are unavailable";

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

/** Figma 3g.1 Defaults: what Mod+T starts. Rendered only where a terminal-default writer exists (D61). */
export function NewTerminalDefaultRow({ control }: { control: ReactNode }) {
  return <SettingsRow label="New terminals start" description={`What runs when you press ${formatShortcut("Mod+T")}`} control={control} />;
}

/** Figma 3g.1 Defaults: the command boundary. Rendered only where a command-policy writer exists (D61). */
export function AskBeforeCommandsRow({ checked, onCheckedChange, disabled }: { checked: boolean; onCheckedChange(checked: boolean): void; disabled?: boolean }) {
  return <SettingsRow label="Ask before commands" description="Ask before shell commands outside project."
    control={<Switch label="Ask before commands" checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />} />;
}
