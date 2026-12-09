import { useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../Select.js";
import { NewChatDefaultRow, StudioDefaultsGroup } from "../../agents-providers/StudioDefaultsGroup.js";
import { SettingsRow } from "../../settings/SettingsRow.js";
import { formatShortcut } from "../primitives/primitive-model.js";
import { Switch } from "../primitives/Switch.js";

function PreviewSelect({ label, choices }: { label: string; choices: [string, ...string[]] }) {
  const [selected, setSelected] = useState(choices[0]);
  return <Select value={selected} onValueChange={setSelected}>
    <SelectTrigger tone="studio" aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent>{choices.map(choice => <SelectItem key={choice} value={choice}>{choice}</SelectItem>)}</SelectContent>
  </Select>;
}

/** Design gallery only. The terminal and command policies have no Settings writer yet. */
export function ProviderDefaultsGallery() {
  const [ask, setAsk] = useState(true);
  const [remember, setRemember] = useState(true);
  return <StudioDefaultsGroup>
    <NewChatDefaultRow control={<PreviewSelect label="New chats use" choices={["Claude · Opus 5", "Codex · GPT-5.5"]} />} />
    <SettingsRow label="New terminals start" description={`What runs when you press ${formatShortcut("Mod+T")}`}
      control={<PreviewSelect label="New terminals start" choices={["Shell (zsh)", "Claude Code"]} />} />
    <SettingsRow label="Ask before commands" description="Ask before shell commands outside project."
      control={<Switch label="Ask before commands" checked={ask} onCheckedChange={setAsk} />} />
    <SettingsRow label="Remember model per project"
      control={<Switch label="Remember model per project" checked={remember} onCheckedChange={setRemember} />} />
  </StudioDefaultsGroup>;
}
