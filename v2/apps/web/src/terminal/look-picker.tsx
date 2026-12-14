import { Button } from "@mos/ui/components/button";
import { Checkbox } from "@mos/ui/components/checkbox";
import { Dialog } from "@mos/ui/components/dialog";
import { TerminalLookPicker, type LookOption } from "@mos/ui/components/terminal-look-picker";

import { looks, setLookPreference, useLookPreference, type LookId } from "./looks";

const options: readonly LookOption<LookId>[] = looks.map((look) => ({
  value: look.id,
  label: look.name,
  background: look.background,
  foreground: look.foreground,
  branch: look.ansi[2] ?? look.foreground,
  change: look.ansi[1] ?? look.foreground,
}));

export const LookFields = () => {
  const preference = useLookPreference();
  return (
    <div className="flex flex-col gap-4">
      <TerminalLookPicker
        label="Terminal look"
        options={options}
        value={preference.look}
        onValueChange={(look) => setLookPreference({ look, followApp: false, chosen: true })}
      />
      <Checkbox
        label="Follow the app's light and dark mode"
        checked={preference.followApp}
        onCheckedChange={(followApp) => setLookPreference({ followApp })}
      />
    </div>
  );
};

export const LookCard = ({ onDone }: { onDone: () => void }) => {
  const finish = () => {
    setLookPreference({ chosen: true });
    onDone();
  };
  return (
    <div className="flex size-full items-center justify-center p-6">
      <section className="flex w-full max-w-190 flex-col gap-5 rounded-xl border border-border bg-card p-6">
        <header className="flex flex-col gap-2">
          <h1 className="text-title">Pick a terminal look</h1>
          <p className="text-muted-foreground">Applies to all terminals.</p>
        </header>
        <LookFields />
        <footer className="flex items-center justify-between">
          <Button variant="ghost" size="md" onClick={finish}>
            Skip
          </Button>
          <Button variant="primary" size="md" onClick={finish}>
            Continue
          </Button>
        </footer>
      </section>
    </div>
  );
};

export const LookDialog = ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) => (
  <Dialog open={open} onOpenChange={onOpenChange} title="Terminal look" width="lg">
    <LookFields />
  </Dialog>
);
