import { SettingSection } from "@mos/ui/components/setting-row";

import { LookFields } from "../terminal/look-picker";

export const TerminalSection = () => (
  <SettingSection title="Terminal">
    <div className="px-1 py-2">
      <LookFields />
    </div>
  </SettingSection>
);
