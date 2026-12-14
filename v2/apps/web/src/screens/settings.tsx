import type { ThemePreference } from "@mos/client/host";
import { Button } from "@mos/ui/components/button";
import { ChoiceCards } from "@mos/ui/components/choice-cards";

import { connectionLabel } from "../labels";
import { setSettingsScope, useSettingsScope } from "../settings-scope";
import { setThemePreference, useThemePreference } from "../theme";
import { useWorld } from "../world";

const WindowPreview = ({ mode }: { mode: "light" | "dark" }) => (
  <span className={mode}>
    <span className="flex h-20 gap-1.5 bg-chrome p-1.5" aria-hidden="true">
      <span className="flex w-1/4 flex-col gap-1 pt-1">
        <span className="h-1.5 w-3/4 rounded-full bg-sidebar-selected" />
        <span className="h-1.5 w-1/2 rounded-full bg-sidebar-selected" />
      </span>
      <span className="flex flex-1 flex-col gap-1 rounded-sm border border-border bg-background p-1.5">
        <span className="h-1.5 w-1/2 rounded-full bg-muted-foreground/40" />
        <span className="h-1.5 w-3/4 rounded-full bg-muted-foreground/20" />
      </span>
    </span>
  </span>
);

const SystemPreview = () => (
  <span className="grid grid-cols-2">
    <WindowPreview mode="light" />
    <WindowPreview mode="dark" />
  </span>
);

const themes = [
  { value: "system", label: "System", preview: <SystemPreview /> },
  { value: "light", label: "Light", preview: <WindowPreview mode="light" /> },
  { value: "dark", label: "Dark", preview: <WindowPreview mode="dark" /> },
] as const satisfies readonly { value: ThemePreference; label: string; preview: unknown }[];

const reachabilityLabel = { online: "Online", retrying: "Retrying", offline: "Offline" } as const;

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex h-row items-center justify-between gap-4 border-b border-border last:border-b-0">
    <span className="text-muted-foreground">{label}</span>
    <span>{value}</span>
  </div>
);

const ComputerSettings = () => {
  const world = useWorld();
  const scope = useSettingsScope();
  const computer = world.computers.find((candidate) => candidate.id === scope);
  if (!computer) return null;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4">
        <h1 className="text-title text-balance">{computer.name}</h1>
        <Button variant="ghost" onClick={() => setSettingsScope(null)}>
          Show all settings
        </Button>
      </div>
      <div className="flex flex-col rounded-lg border border-border bg-card px-3.5">
        <Row label="Connection" value={connectionLabel(computer)} />
        <Row label="Status" value={reachabilityLabel[computer.reachability]} />
        <Row label="This computer" value={computer.isThisComputer ? "Yes" : "No"} />
      </div>
    </section>
  );
};

export const SettingsScreen = () => {
  const theme = useThemePreference();
  const scope = useSettingsScope();
  return (
    <div className="flex max-w-2xl flex-col gap-6 px-6 pt-3 pb-8">
      <ComputerSettings />
      {scope ? (
        <h2 className="text-heading text-balance">Appearance · all computers</h2>
      ) : (
        <h1 className="text-title text-balance">Appearance</h1>
      )}
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-body font-semibold">Theme</h2>
          <p className="text-small text-muted-foreground">System follows your computer’s light or dark setting.</p>
        </div>
        <ChoiceCards label="Theme" choices={themes} value={theme} onValueChange={setThemePreference} />
      </section>
    </div>
  );
};
