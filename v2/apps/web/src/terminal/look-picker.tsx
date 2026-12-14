import { Button } from "@mos/ui/components/button";
import { Checkbox } from "@mos/ui/components/checkbox";
import { Dialog } from "@mos/ui/components/dialog";
import { Select } from "@mos/ui/components/select";
import { Slider } from "@mos/ui/components/slider";
import { TerminalLookPicker, type LookOption } from "@mos/ui/components/terminal-look-picker";

import { fontOptions, fontSizeLimits, setTerminalFont, useTerminalFont } from "./font";
import { looks, setLookPreference, useLookPreference, type LookId } from "./looks";

const options: readonly LookOption<LookId>[] = looks.map((look) => ({
  value: look.id,
  label: look.name,
  background: look.background,
  foreground: look.foreground,
  branch: look.ansi[2] ?? look.foreground,
  change: look.ansi[1] ?? look.foreground,
}));

const FontFields = () => {
  const font = useTerminalFont();
  return (
    <div className="grid grid-cols-2 items-end gap-4">
      <Select
        label="Font"
        options={fontOptions}
        value={font.family}
        onValueChange={(family) => setTerminalFont({ family })}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-small text-muted-foreground">Size</span>
        <Slider
          label="Font size"
          value={font.size}
          min={fontSizeLimits.min}
          max={fontSizeLimits.max}
          step={1}
          format={(size) => `${size} px`}
          onValueChange={(size) => setTerminalFont({ size })}
          onReset={() => setTerminalFont({ size: fontSizeLimits.initial })}
          resetLabel={`Back to ${fontSizeLimits.initial} px`}
        />
      </div>
    </div>
  );
};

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
      <FontFields />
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
